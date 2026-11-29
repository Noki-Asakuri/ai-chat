/* oxlint-disable no-await-in-loop -- Migration writes are intentionally sequenced within each batch. */
import { Migrations } from "@convex-dev/migrations";
import { v } from "convex/values";

import { components, internal } from "./_generated/api";
import type { DataModel, Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";

import { DEFAULT_THREAD_MODEL, mergeUserPreferences } from "./functions/users";
import { backfillModelTokens, isHistoricalBranchCopy, recordStatisticsMessage, recordStatisticsThread } from "./functions/statistics";
import {
  CURRENT_MESSAGE_GRAPH_VERSION,
  MAX_ASSISTANT_VARIANTS_PER_TURN,
} from "./schema";

/**
 * Initialize migrations component with DataModel for proper typing.
 */
export const migrations = new Migrations<DataModel>(components.migrations);

/**
 * Generic runner you can use to run a single migration by name:
 * Example:
 *   bunx convex run migrations:run '{fn:"migrations:backfillMessages"}'
 */
export const run = migrations.runner();

export const backfillStatisticsModelTokens = migrations.define({
  table: "messages",
  batchSize: 50,
  migrateOne: backfillModelTokens,
});

export const runBackfillStatisticsModelTokens = migrations.runner([
  internal.migrations.backfillStatisticsModelTokens,
]);

export const backfillMonthlyStatisticsThreads = migrations.define({
  table: "threads",
  batchSize: 50,
  migrateOne: recordStatisticsThread,
});

export const backfillMonthlyStatisticsMessages = migrations.define({
  table: "messages",
  batchSize: 50,
  migrateOne: async (ctx, message) => {
    if (message.statisticsRecorded) return;
    if (await isHistoricalBranchCopy(ctx, message)) {
      await ctx.db.patch(message._id, { statisticsRecorded: true });
      return;
    }
    await recordStatisticsMessage(ctx, message);
  },
});

export const markStatisticsHistoryReady = migrations.define({
  table: "users",
  migrateOne: async () => ({ statisticsHistoryReady: true }),
});

export const runBackfillMonthlyStatistics = migrations.runner([
  internal.migrations.backfillMonthlyStatisticsThreads,
  internal.migrations.backfillMonthlyStatisticsMessages,
  internal.migrations.markStatisticsHistoryReady,
]);

function getThreadModelConfigFromMessages(messages: Doc<"messages">[]): {
  latestModel: string;
  latestModelParams: NonNullable<Doc<"threads">["latestModelParams"]>;
} | null {
  for (const message of messages) {
    if (message.role !== "assistant") continue;

    const latestModel = message.metadata?.model.request?.trim();
    if (!latestModel) continue;

    const modelParams = message.metadata?.modelParams;
    if (!modelParams) continue;

    return {
      latestModel,
      latestModelParams: {
        effort: modelParams.effort,
        webSearch: modelParams.webSearch,
        profile: modelParams.profile ?? null,
      },
    };
  }

  return null;
}

type FinalizedStreamingParts = {
  changed: boolean;
  parts: Doc<"messages">["parts"];
};

function finalizeStreamingParts(parts: Doc<"messages">["parts"]): FinalizedStreamingParts {
  let changed = false;
  const nextParts: Array<Doc<"messages">["parts"][number]> = [];

  for (const part of parts) {
    if ((part.type === "text" || part.type === "reasoning") && part.state === "streaming") {
      nextParts.push({ ...part, state: "done" });
      changed = true;
      continue;
    }

    nextParts.push(part);
  }

  return { changed, parts: changed ? nextParts : parts };
}

export const backfillThreadModelConfig = migrations.define({
  table: "threads",
  migrateOne: async (ctx, thread) => {
    if (thread.latestModel && thread.latestModelParams) {
      return;
    }

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_threadId", (q) => q.eq("threadId", thread._id))
      .order("desc")
      .collect();

    const configFromMessages = getThreadModelConfigFromMessages(messages);

    if (configFromMessages) {
      await ctx.db.patch(thread._id, configFromMessages);
      return;
    }

    await ctx.db.patch(thread._id, {
      latestModel: DEFAULT_THREAD_MODEL,
      latestModelParams: {
        effort: "medium",
        webSearch: false,
        profile: null,
      },
    });
  },
});

export const backfillUserPreferenceDefaults = migrations.define({
  table: "users",
  migrateOne: async (ctx, user) => {
    await ctx.db.patch(user._id, { preferences: mergeUserPreferences(user.preferences) });
  },
});

export const finalizeStreamingMessageParts = migrations.define({
  table: "messages",
  migrateOne: async (ctx, message) => {
    if (!Array.isArray(message.parts)) return;

    const { changed, parts } = finalizeStreamingParts(message.parts);
    if (!changed) return;

    await ctx.db.patch(message._id, { parts });
  },
});

export const backfillUserStatsFromMessages = migrations.define({
  table: "users",
  migrateOne: async (ctx, user) => {
    await ctx.scheduler.runAfter(0, internal.functions.userStats.migrateUserStatsFromMessages, {
      userId: user.userId,
    });
  },
});

export const prepareMessageGraphMigration = migrations.define({
  table: "threads",
  batchSize: 50,
  migrateOne: async (_ctx, thread) => {
    if (thread.messageGraphVersion === undefined) return undefined;
    return { messageGraphVersion: undefined };
  },
});

export const backfillMessageGraphParents = migrations.define({
  table: "messages",
  batchSize: 50,
  migrateOne: async (ctx, message) => {
    if (message.messageGraphIssue) {
      return { messageGraphVersion: undefined };
    }

    if (message.role === "user") {
      if (message.parentUserMessageId === undefined && message.variantIndex === undefined) {
        if (message.messageGraphVersion === undefined) return undefined;
        return { messageGraphVersion: undefined };
      }
      return {
        parentUserMessageId: undefined,
        variantIndex: undefined,
        messageGraphVersion: undefined,
      };
    }

    if (message.parentUserMessageId) {
      const parent = await ctx.db.get("messages", message.parentUserMessageId);
      if (
        parent?.role === "user" &&
        parent.threadId === message.threadId &&
        parent.userId === message.userId
      ) {
        if (message.messageGraphVersion === undefined) return undefined;
        return { messageGraphVersion: undefined };
      }

      console.warn("Assistant has an invalid explicit parent", {
        messageId: message._id,
        parentUserMessageId: message.parentUserMessageId,
        threadId: message.threadId,
      });
      return {
        parentUserMessageId: undefined,
        messageGraphVersion: undefined,
        messageGraphIssue: "invalidParent" as const,
      };
    }

    const reverseParents = await ctx.db
      .query("messages")
      .withIndex("by_threadId_activeAssistantMessageId", (q) =>
        q.eq("threadId", message.threadId).eq("activeAssistantMessageId", message._id),
      )
      .take(2);

    if (reverseParents.length > 1) {
      console.warn("Ambiguous assistant parent", {
        messageId: message._id,
        threadId: message.threadId,
      });
      return {
        parentUserMessageId: undefined,
        messageGraphVersion: undefined,
        messageGraphIssue: "ambiguousParent" as const,
      };
    }

    const reverseParent = reverseParents[0];
    if (reverseParent) {
      if (reverseParent.role === "user" && reverseParent.userId === message.userId) {
        return {
          parentUserMessageId: reverseParent._id,
          messageGraphVersion: undefined,
        };
      }

      console.warn("Assistant has an invalid reverse parent", {
        messageId: message._id,
        reverseParentId: reverseParent._id,
        threadId: message.threadId,
      });
      return {
        parentUserMessageId: undefined,
        messageGraphVersion: undefined,
        messageGraphIssue: "invalidParent" as const,
      };
    }

    const fallbackParent = await ctx.db
      .query("messages")
      .withIndex("by_userId_threadId_role", (q) =>
        q
          .eq("userId", message.userId)
          .eq("threadId", message.threadId)
          .eq("role", "user")
          .lt("_creationTime", message._creationTime),
      )
      .order("desc")
      .first();

    if (!fallbackParent) {
      console.warn("Assistant has no preceding user message", {
        messageId: message._id,
        threadId: message.threadId,
      });
      return {
        parentUserMessageId: undefined,
        messageGraphVersion: undefined,
        messageGraphIssue: "invalidParent" as const,
      };
    }

    return {
      parentUserMessageId: fallbackParent._id,
      messageGraphVersion: undefined,
    };
  },
});

export const normalizeMessageGraphVariantIndexes = migrations.define({
  table: "messages",
  batchSize: 1,
  migrateOne: async (ctx, message) => {
    if (message.role !== "user") return undefined;
    if (message.messageGraphIssue === "variantLimit") {
      return { messageGraphVersion: undefined };
    }

    const variants = await ctx.db
      .query("messages")
      .withIndex("by_threadId_parentUserMessageId", (q) =>
        q.eq("threadId", message.threadId).eq("parentUserMessageId", message._id),
      )
      .take(MAX_ASSISTANT_VARIANTS_PER_TURN + 1);

    if (variants.length > MAX_ASSISTANT_VARIANTS_PER_TURN) {
      console.warn("Assistant variant limit exceeded", {
        messageId: message._id,
        threadId: message.threadId,
      });
      await ctx.db.patch("threads", message.threadId, { messageGraphVersion: undefined });
      return {
        messageGraphVersion: undefined,
        messageGraphIssue: "variantLimit" as const,
      };
    }

    variants.sort((left, right) => {
      const createdAtDelta = left.createdAt - right.createdAt;
      if (createdAtDelta !== 0) return createdAtDelta;

      const creationTimeDelta = left._creationTime - right._creationTime;
      if (creationTimeDelta !== 0) return creationTimeDelta;

      return left.updatedAt - right.updatedAt;
    });

    let changed = false;
    for (let variantIndex = 0; variantIndex < variants.length; variantIndex += 1) {
      const variant = variants[variantIndex];
      if (!variant || variant.variantIndex === variantIndex) continue;

      changed = true;
      await ctx.db.patch(variant._id, {
        variantIndex,
        messageGraphVersion: undefined,
      });
    }

    if (!changed) return undefined;

    await ctx.db.patch("threads", message.threadId, { messageGraphVersion: undefined });
    return { messageGraphVersion: undefined };
  },
});

export const repairMessageGraphActiveAssistants = migrations.define({
  table: "messages",
  batchSize: 50,
  migrateOne: async (ctx, message) => {
    if (message.role === "assistant") {
      if (message.activeAssistantMessageId === undefined) return undefined;
      return { activeAssistantMessageId: undefined, messageGraphVersion: undefined };
    }

    if (!message.activeAssistantMessageId) return undefined;

    const activeAssistant = await ctx.db.get("messages", message.activeAssistantMessageId);
    if (
      activeAssistant?.role === "assistant" &&
      activeAssistant.threadId === message.threadId &&
      activeAssistant.userId === message.userId &&
      activeAssistant.parentUserMessageId === message._id
    ) {
      return undefined;
    }

    console.warn("User has an invalid active assistant", {
      activeAssistantMessageId: message.activeAssistantMessageId,
      messageId: message._id,
      threadId: message.threadId,
    });
    return { activeAssistantMessageId: undefined, messageGraphVersion: undefined };
  },
});

export const certifyMessageGraphs = migrations.define({
  table: "messages",
  batchSize: 1,
  migrateOne: async (ctx, message) => {
    if (message.role !== "user") return undefined;
    if (message.parentUserMessageId !== undefined || message.variantIndex !== undefined) return undefined;
    if (message.messageGraphIssue !== undefined) return undefined;

    const thread = await ctx.db.get("threads", message.threadId);
    if (!thread || thread.userId !== message.userId) return undefined;

    const variants = await ctx.db
      .query("messages")
      .withIndex("by_threadId_parentUserMessageId", (q) =>
        q.eq("threadId", message.threadId).eq("parentUserMessageId", message._id),
      )
      .take(MAX_ASSISTANT_VARIANTS_PER_TURN + 1);
    if (variants.length > MAX_ASSISTANT_VARIANTS_PER_TURN) return undefined;

    variants.sort((left, right) => (left.variantIndex ?? -1) - (right.variantIndex ?? -1));
    for (let variantIndex = 0; variantIndex < variants.length; variantIndex += 1) {
      const variant = variants[variantIndex];
      if (
        variant?.role !== "assistant" ||
        variant.userId !== message.userId ||
        variant.parentUserMessageId !== message._id ||
        variant.activeAssistantMessageId !== undefined ||
        variant.messageGraphIssue !== undefined ||
        variant.variantIndex !== variantIndex
      ) {
        return undefined;
      }
    }

    if (message.activeAssistantMessageId) {
      const activeAssistant = variants.find(
        (variant) => variant._id === message.activeAssistantMessageId,
      );
      if (!activeAssistant) return undefined;
    }

    for (const variant of variants) {
      await ctx.db.patch(variant._id, {
        messageGraphVersion: CURRENT_MESSAGE_GRAPH_VERSION,
      });
    }
    return { messageGraphVersion: CURRENT_MESSAGE_GRAPH_VERSION };
  },
});

export const markMigratedMessageGraphs = migrations.define({
  table: "threads",
  batchSize: 50,
  migrateOne: async (ctx, thread) => {
    const firstMessage = await ctx.db
      .query("messages")
      .withIndex("by_threadId", (q) => q.eq("threadId", thread._id))
      .first();

    if (!firstMessage) return { messageGraphVersion: CURRENT_MESSAGE_GRAPH_VERSION };

    const uncertifiedMessage = await ctx.db
      .query("messages")
      .withIndex("by_threadId_messageGraphVersion", (q) =>
        q.eq("threadId", thread._id).eq("messageGraphVersion", undefined),
      )
      .first();
    const olderMessage = await ctx.db
      .query("messages")
      .withIndex("by_threadId_messageGraphVersion", (q) =>
        q.eq("threadId", thread._id).lt("messageGraphVersion", CURRENT_MESSAGE_GRAPH_VERSION),
      )
      .first();
    const newerMessage = await ctx.db
      .query("messages")
      .withIndex("by_threadId_messageGraphVersion", (q) =>
        q.eq("threadId", thread._id).gt("messageGraphVersion", CURRENT_MESSAGE_GRAPH_VERSION),
      )
      .first();

    if (uncertifiedMessage || olderMessage || newerMessage) {
      console.warn("Thread message graph remains incomplete", {
        messageId:
          uncertifiedMessage?._id ?? olderMessage?._id ?? newerMessage?._id ?? firstMessage._id,
        threadId: thread._id,
      });
      return undefined;
    }

    return { messageGraphVersion: CURRENT_MESSAGE_GRAPH_VERSION };
  },
});

export const runBackfillThreadModelConfig = migrations.runner([
  internal.migrations.backfillThreadModelConfig,
]);

export const runBackfillUserPreferenceDefaults = migrations.runner([
  internal.migrations.backfillUserPreferenceDefaults,
]);

export const runFinalizeStreamingMessageParts = migrations.runner([
  internal.migrations.finalizeStreamingMessageParts,
]);

export const runBackfillUserStatsFromMessages = migrations.runner([
  internal.migrations.backfillUserStatsFromMessages,
]);

export const runBackfillMessageGraphs = migrations.runner([
  internal.migrations.prepareMessageGraphMigration,
  internal.migrations.backfillMessageGraphParents,
  internal.migrations.normalizeMessageGraphVariantIndexes,
  internal.migrations.repairMessageGraphActiveAssistants,
  internal.migrations.certifyMessageGraphs,
  internal.migrations.markMigratedMessageGraphs,
]);

const MESSAGE_COUNT_PAGE_SIZE = 256;
// Well under the 16 MiB a transaction may read, since messages can be large.
const MESSAGE_COUNT_PAGE_BYTES = 4 * 1024 * 1024;

/**
 * Stores a thread's message and attachment counts; the messages trigger in `triggers.ts` keeps them current
 * after that. A long thread can hold more messages than one transaction may read, so the messages are counted
 * a page at a time, each page in its own scheduled transaction.
 */
export async function backfillThreadMessageCount(ctx: MutationCtx, thread: Doc<"threads">): Promise<void> {
  if (thread.messageCount !== undefined && thread.attachmentCount !== undefined) return;
  await ctx.scheduler.runAfter(0, internal.migrations.countThreadMessagesPage, { threadId: thread._id });
}

// The running totals live on the thread, not in the job's arguments, so the trigger can correct them when a
// message that was already counted is deleted or edited before the count finishes. Messages added meanwhile
// sort after the saved cursor, so a later page counts them. Imported messages can share a `_creationTime`, so
// the counted ones at the boundary are listed by id for the trigger.
export const countThreadMessagesPage = internalMutation({
  args: { threadId: v.id("threads") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) return null;
    if (thread.messageCount !== undefined && thread.attachmentCount !== undefined) return null;

    const progress = thread.messageCountBackfill;
    const page = await ctx.db
      .query("messages")
      .withIndex("by_threadId", (q) => q.eq("threadId", args.threadId))
      .paginate({
        cursor: progress?.cursor ?? null,
        numItems: MESSAGE_COUNT_PAGE_SIZE,
        maximumBytesRead: MESSAGE_COUNT_PAGE_BYTES,
      });

    const messages = (progress?.messages ?? 0) + page.page.length;
    const attachments =
      (progress?.attachments ?? 0) + page.page.reduce((total, message) => total + message.attachments.length, 0);

    if (page.isDone) {
      await ctx.db.patch("threads", args.threadId, {
        messageCount: messages,
        attachmentCount: attachments,
        messageCountBackfill: undefined,
      });
      return null;
    }

    const countedThrough = page.page.at(-1)?._creationTime ?? progress?.countedThrough ?? -1;
    const boundaryIds = [
      ...(progress?.countedThrough === countedThrough ? progress.boundaryIds : []),
      ...page.page.filter((message) => message._creationTime === countedThrough).map((message) => message._id),
    ];
    await ctx.db.patch("threads", args.threadId, {
      messageCountBackfill: { cursor: page.continueCursor, countedThrough, boundaryIds, messages, attachments },
    });
    await ctx.scheduler.runAfter(0, internal.migrations.countThreadMessagesPage, { threadId: args.threadId });
    return null;
  },
});

export const backfillThreadMessageCounts = migrations.define({
  table: "threads",
  migrateOne: backfillThreadMessageCount,
});

export const runBackfillThreadMessageCounts = migrations.runner([
  internal.migrations.backfillThreadMessageCounts,
]);
