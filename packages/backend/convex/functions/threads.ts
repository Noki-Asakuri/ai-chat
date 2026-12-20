/* oxlint-disable no-await-in-loop -- Thread graph cloning and transaction writes are order-dependent. */
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { query } from "../_generated/server";
import { internalMutation } from "../triggers";
import { recordStatisticsThread } from "./statistics";

import { authenticatedMutation, authenticatedQuery, authenticatedUserIdQuery } from "../components";
import {
  AISDKModelParams,
  CURRENT_MESSAGE_GRAPH_VERSION,
  MAX_ASSISTANT_VARIANTS_PER_TURN,
  status,
} from "../schema";

const MAX_BULK_THREAD_UPDATES = 500;
const SETTLE_INACTIVE_THREADS_PAGE_SIZE = 100;
const AUTO_SETTLE_USERS_PAGE_SIZE = 25;
const DAY_MS = 24 * 60 * 60 * 1000;

function serializeThread(thread: Doc<"threads">) {
  return {
    _id: thread._id,
    _creationTime: thread._creationTime,
    title: thread.title,
    userId: thread.userId,
    updatedAt: thread.updatedAt,
    lastViewedAt: thread.lastViewedAt,
    pinned: thread.pinned,
    settled: thread.settled,
    branchedFrom: thread.branchedFrom,
    latestModel: thread.latestModel,
    latestModelParams: thread.latestModelParams,
    groupId: thread.groupId,
    status: thread.status,
  };
}

const threadValidator = v.object({
  _id: v.id("threads"),
  _creationTime: v.number(),
  title: v.string(),
  userId: v.string(),
  updatedAt: v.number(),
  lastViewedAt: v.optional(v.number()),
  pinned: v.boolean(),
  settled: v.optional(v.boolean()),
  branchedFrom: v.optional(v.id("threads")),
  latestModel: v.string(),
  latestModelParams: AISDKModelParams,
  groupId: v.nullable(v.id("groups")),
  status,
});

export const createThread = authenticatedMutation({
  args: {
    title: v.optional(v.string()),
    groupId: v.nullable(v.id("groups")),

    latestModel: v.string(),
    latestModelParams: AISDKModelParams,
  },
  handler: async (ctx, args) => {
    const user = ctx.user;
    const now = Date.now();

    if (args.groupId) {
      const group = await ctx.db.get("groups", args.groupId);
      if (!group) throw new Error("Group not found");
      if (group.userId !== user.userId) throw new Error("Not authorized");
    }

    await ctx.runMutation(internal.functions.userStats.incrementThreads, {
      userId: user.userId,
    });


    const threadId = await ctx.db.insert("threads", {
      title: args.title ?? "New Chat",
      pinned: false,
      settled: false,
      messageGraphVersion: CURRENT_MESSAGE_GRAPH_VERSION,
      status: "pending",
      userId: user.userId,
      updatedAt: now + 1,
      lastViewedAt: now,
      groupId: args.groupId,
      messageCount: 0,
      attachmentCount: 0,

      latestModel: args.latestModel,
      latestModelParams: args.latestModelParams,
    });
    const thread = await ctx.db.get("threads", threadId);
    if (thread) await recordStatisticsThread(ctx, thread);
    return threadId;
  },
});

export const updateThreadModelConfig = authenticatedMutation({
  args: {
    threadId: v.id("threads"),
    latestModel: v.string(),
    latestModelParams: AISDKModelParams,
  },
  handler: async (ctx, args) => {
    const user = ctx.user;

    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) throw new Error("Thread not found");
    if (thread.userId !== user.userId) throw new Error("Not authorized");

    // A profile left out keeps whatever the thread has: a thread that never saved one keeps
    // following its group's default, and one that did keeps it.
    const { profile: sentProfile, ...sentParams } = args.latestModelParams;
    const profile = sentProfile === undefined ? thread.latestModelParams?.profile : sentProfile;
    // The key is left off rather than set to undefined, which would be stored as null.
    const latestModelParams = profile === undefined ? sentParams : { ...sentParams, profile };

    if (
      thread.latestModel === args.latestModel &&
      thread.latestModelParams?.effort === latestModelParams.effort &&
      thread.latestModelParams?.webSearch === latestModelParams.webSearch &&
      thread.latestModelParams?.profile === profile
    ) {
      return;
    }

    await ctx.db.patch(args.threadId, {
      latestModel: args.latestModel,
      latestModelParams,
    });
  },
});

export const branchThread = authenticatedMutation({
  args: { threadId: v.id("threads"), assistantMessageId: v.id("messages") },
  handler: async (ctx, args) => {
    const user = ctx.user;
    const now = Date.now();

    const thread = await ctx.db.get(args.threadId);
    if (!thread) throw new Error("Thread not found");
    if (thread.userId !== user.userId) throw new Error("Not authorized");

    const lastMessage = await ctx.db.get("messages", args.assistantMessageId);
    if (!lastMessage) throw new Error("Message not found");
    if (lastMessage.userId !== user.userId) throw new Error("Not authorized");
    if (lastMessage.threadId !== args.threadId) throw new Error("Message is not in thread");
    if (lastMessage.role !== "assistant") throw new Error("Message is not an assistant response");

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_threadId", (q) =>
        q.eq("threadId", args.threadId).lte("_creationTime", lastMessage._creationTime),
      )
      .order("asc")
      .collect();

    const newThreadId = await ctx.db.insert("threads", {
      updatedAt: now + 1,
      lastViewedAt: now + 1,
      userId: user.userId,
      status: "complete",
      pinned: false,
      settled: false,
      title: thread.title,
      branchedFrom: args.threadId,
      groupId: null,
      // The copies below go through `rawDb`, so the branch starts with its final counts.
      messageCount: messages.length,
      attachmentCount: messages.reduce((total, message) => total + message.attachments.length, 0),
      latestModel: thread.latestModel,
      latestModelParams: thread.latestModelParams,
    });

    const copiedMessageIds = new Map<Id<"messages">, Id<"messages">>();
    const newThread = await ctx.db.get("threads", newThreadId);
    if (newThread) await recordStatisticsThread(ctx, newThread);
    const sourceMessagesById = new Map(messages.map((message) => [message._id, message]));
    const copiedAssistantsByUserId = new Map<Id<"messages">, Doc<"messages">[]>();
    const variantIndexesByUserId = new Map<Id<"messages">, number[]>();
    let hasCompleteMessageGraph = true;

    for (const message of messages) {
      if (message.threadId !== args.threadId || message.userId !== user.userId) {
        throw new Error("Thread contains an invalid message owner");
      }
      if (message.messageGraphIssue !== undefined) {
        hasCompleteMessageGraph = false;
      }

      if (message.role === "user") {
        if (message.parentUserMessageId !== undefined || message.variantIndex !== undefined) {
          hasCompleteMessageGraph = false;
        }

        if (message.activeAssistantMessageId) {
          const activeAssistant = sourceMessagesById.get(message.activeAssistantMessageId);
          if (activeAssistant && activeAssistant.parentUserMessageId !== message._id) {
            hasCompleteMessageGraph = false;
          }
        }
        continue;
      }

      const parentMessage = message.parentUserMessageId
        ? sourceMessagesById.get(message.parentUserMessageId)
        : undefined;
      if (parentMessage?.role !== "user" || message.variantIndex === undefined) {
        hasCompleteMessageGraph = false;
        continue;
      }

      const variantIndexes = variantIndexesByUserId.get(parentMessage._id) ?? [];
      variantIndexes.push(message.variantIndex);
      variantIndexesByUserId.set(parentMessage._id, variantIndexes);

      const copiedAssistants = copiedAssistantsByUserId.get(parentMessage._id) ?? [];
      copiedAssistants.push(message);
      copiedAssistantsByUserId.set(parentMessage._id, copiedAssistants);
    }

    for (const variantIndexes of variantIndexesByUserId.values()) {
      if (variantIndexes.length > MAX_ASSISTANT_VARIANTS_PER_TURN) {
        hasCompleteMessageGraph = false;
        continue;
      }

      variantIndexes.sort((left, right) => left - right);
      for (let index = 0; index < variantIndexes.length; index += 1) {
        if (variantIndexes[index] !== index) hasCompleteMessageGraph = false;
      }
    }

    for (const {
      _id,
      _creationTime,
      parentUserMessageId: _parentUserMessageId,
      activeAssistantMessageId: _activeAssistantMessageId,
      messageGraphVersion: _messageGraphVersion,
      ...message
    } of messages) {
      const copiedMessageId = await ctx.rawDb.insert("messages", {
        ...message,

        userId: user.userId,
        threadId: newThreadId,
        messageId: crypto.randomUUID(),
        statisticsRecorded: true,
        modelTokensRecorded: true,

        parentUserMessageId: undefined,
        activeAssistantMessageId: undefined,
        messageGraphVersion: hasCompleteMessageGraph
          ? CURRENT_MESSAGE_GRAPH_VERSION
          : undefined,
        messageGraphIssue: message.messageGraphIssue,

        createdAt: Date.now() + 1,
        updatedAt: Date.now() + 2,
      });

      copiedMessageIds.set(_id, copiedMessageId);
    }

    for (const message of messages) {
      const copiedMessageId = copiedMessageIds.get(message._id);
      if (!copiedMessageId) continue;

      if (message.role === "assistant") {
        const parentMessage = message.parentUserMessageId
          ? sourceMessagesById.get(message.parentUserMessageId)
          : undefined;
        const copiedParentId =
          parentMessage?.role === "user" &&
          parentMessage.threadId === args.threadId &&
          parentMessage.userId === user.userId
            ? copiedMessageIds.get(parentMessage._id)
            : undefined;

        if (!copiedParentId) {
          hasCompleteMessageGraph = false;
          continue;
        }

        await ctx.rawDb.patch(copiedMessageId, { parentUserMessageId: copiedParentId });
        continue;
      }

      const activeAssistant = message.activeAssistantMessageId
        ? sourceMessagesById.get(message.activeAssistantMessageId)
        : undefined;
      const copiedActiveAssistantId =
        activeAssistant?.role === "assistant" &&
        activeAssistant.threadId === args.threadId &&
        activeAssistant.userId === user.userId &&
        activeAssistant.parentUserMessageId === message._id
          ? copiedMessageIds.get(activeAssistant._id)
          : undefined;

      const copiedAssistants = copiedAssistantsByUserId.get(message._id) ?? [];
      const copiedFallbackAssistantId = copiedAssistants[copiedAssistants.length - 1]?._id;
      const nextActiveAssistantId =
        copiedActiveAssistantId ??
        (copiedFallbackAssistantId ? copiedMessageIds.get(copiedFallbackAssistantId) : undefined);

      if (nextActiveAssistantId) {
        await ctx.rawDb.patch(copiedMessageId, {
          activeAssistantMessageId: nextActiveAssistantId,
        });
      }
    }

    if (hasCompleteMessageGraph) {
      await ctx.db.patch(newThreadId, {
        messageGraphVersion: CURRENT_MESSAGE_GRAPH_VERSION,
      });
    }

    return newThreadId;
  },
});

export const getAllThreads = authenticatedQuery({
  args: {
    query: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = ctx.user;

    const limit = args.limit ?? 200;

    // No search query: return all pinned + first N non-pinned ordered by updatedAt desc
    if (!args.query || args.query.trim() === "") {
      const pinned = await ctx.db
        .query("threads")
        .withIndex("by_userId_pinned_updatedAt", (q) => q.eq("userId", user.userId).eq("pinned", true))
        .order("desc")
        .collect();

      const nonPinned = await ctx.db
        .query("threads")
        .withIndex("by_userId_updatedAt", (q) => q.eq("userId", user.userId))
        .order("desc")
        .filter((q) => q.neq(q.field("pinned"), true))
        .take(limit);

      return [...pinned, ...nonPinned].map((thread) => (Object.assign(thread, { pinned: thread.pinned ?? false })));
    }

    // With search query: include only pinned that match + up to N non-pinned that match
    const search = args.query.trim();

    const pinnedMatches = await ctx.db
      .query("threads")
      .withSearchIndex("search_title", (q) =>
        q.search("title", search).eq("userId", user.userId).eq("pinned", true),
      )
      .take(1024);

    const nonPinnedMatches = await ctx.db
      .query("threads")
      .withSearchIndex("search_title", (q) => q.search("title", search).eq("userId", user.userId))
      .filter((q) => q.neq(q.field("pinned"), true))
      .take(limit);

    return [...pinnedMatches, ...nonPinnedMatches];
  },
});

export const listSettledThreads = authenticatedQuery({
  args: {
    groupId: v.nullable(v.id("groups")),
    query: v.string(),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(threadValidator),
  handler: async (ctx, args) => {
    const user = ctx.user;
    const search = args.query.trim();

    if (search.length > 0) {
      const result = await ctx.db
        .query("threads")
        .withSearchIndex("search_title_by_userId_settled_groupId", (q) =>
          q.search("title", search).eq("userId", user.userId).eq("settled", true).eq("groupId", args.groupId),
        )
        .paginate(args.paginationOpts);

      return { ...result, page: result.page.map(serializeThread) };
    }

    const result = await ctx.db
      .query("threads")
      .withIndex("by_userId_settled_groupId_updatedAt", (q) =>
        q.eq("userId", user.userId).eq("settled", true).eq("groupId", args.groupId),
      )
      .order("desc")
      .paginate(args.paginationOpts);

    return { ...result, page: result.page.map(serializeThread) };
  },
});

export const markThreadViewed = authenticatedMutation({
  args: { threadId: v.id("threads") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = ctx.user;
    const thread = await ctx.db.get("threads", args.threadId);

    if (!thread) throw new Error("Thread not found");
    if (thread.userId !== user.userId) throw new Error("Not authorized");

    await ctx.db.patch(args.threadId, {
      lastViewedAt: Math.max(Date.now(), thread.updatedAt),
    });

    return null;
  },
});

const libraryThreadValidator = v.object({
  _id: v.id("threads"),
  _creationTime: v.number(),

  title: v.string(),
  updatedAt: v.number(),
  pinned: v.boolean(),
  settled: v.boolean(),
  shared: v.boolean(),
  status,
  groupId: v.nullable(v.id("groups")),
  branchedFrom: v.optional(v.id("threads")),
  latestModel: v.string(),

  // Both null until the `backfillThreadMessageCounts` migration has counted this thread.
  messageCount: v.nullable(v.number()),
  attachmentCount: v.nullable(v.number()),
});

// Convex caps an array in a return value at 8,192 items, so the rows come back in chunks of this size.
const LIBRARY_CHUNK_SIZE = 4096;

/**
 * Every thread the user owns, with the counts the settings library filters and sorts by.
 * The library filters, sorts and pages on the client, so totals and sorting cover all threads.
 */
export const listThreadLibrary = authenticatedUserIdQuery({
  args: {},
  returns: v.object({
    // Flatten these on the client.
    threadChunks: v.array(v.array(libraryThreadValidator)),
    groups: v.array(v.object({ _id: v.id("groups"), title: v.string() })),
  }),
  handler: async (ctx) => {
    const [threads, shares, groups] = await Promise.all([
      ctx.db
        .query("threads")
        .withIndex("by_userId_updatedAt", (q) => q.eq("userId", ctx.userId))
        .order("desc")
        .collect(),
      ctx.db
        .query("threadShares")
        .withIndex("by_ownerUserId", (q) => q.eq("ownerUserId", ctx.userId))
        .collect(),
      ctx.db
        .query("groups")
        .withIndex("by_userId", (q) => q.eq("userId", ctx.userId))
        .order("asc")
        .collect(),
    ]);

    const sharedThreadIds = new Set(shares.map((share) => share.threadId));
    const threadIds = new Set(threads.map((thread) => thread._id));

    const rows = threads.map((thread) => {
      const counted = thread.messageCount !== undefined && thread.attachmentCount !== undefined;
      return {
        _id: thread._id,
        _creationTime: thread._creationTime,

        title: thread.title,
        updatedAt: thread.updatedAt,
        pinned: thread.pinned,
        settled: thread.settled === true,
        shared: sharedThreadIds.has(thread._id),
        status: thread.status,
        groupId: thread.groupId,
        // Deleting a thread leaves its branches pointing at it, so only link parents that still exist.
        branchedFrom:
          thread.branchedFrom !== undefined && threadIds.has(thread.branchedFrom)
            ? thread.branchedFrom
            : undefined,
        latestModel: thread.latestModel,

        messageCount: counted ? (thread.messageCount ?? null) : null,
        attachmentCount: counted ? (thread.attachmentCount ?? null) : null,
      };
    });

    const threadChunks = [];
    for (let start = 0; start < rows.length; start += LIBRARY_CHUNK_SIZE) {
      threadChunks.push(rows.slice(start, start + LIBRARY_CHUNK_SIZE));
    }

    return {
      threadChunks,
      groups: groups.map((group) => ({ _id: group._id, title: group.title })),
    };
  },
});

/** Apply one action to many threads in a single transaction. Threads the action can't apply to are skipped. */
export const updateThreadsInBulk = authenticatedMutation({
  args: {
    threadIds: v.array(v.id("threads")),
    action: v.union(
      v.object({ type: v.literal("pin"), pinned: v.boolean() }),
      v.object({ type: v.literal("settle") }),
      v.object({ type: v.literal("unsettle") }),
      v.object({ type: v.literal("move"), groupId: v.nullable(v.id("groups")) }),
    ),
  },
  returns: v.object({ updated: v.number(), skipped: v.number() }),
  handler: async (ctx, args) => {
    const userId = ctx.user.userId;
    const threadIds = [...new Set(args.threadIds)];
    if (threadIds.length > MAX_BULK_THREAD_UPDATES) {
      throw new Error(`Select at most ${MAX_BULK_THREAD_UPDATES} threads at a time`);
    }

    const action = args.action;
    if (action.type === "move" && action.groupId !== null) {
      const group = await ctx.db.get("groups", action.groupId);
      if (!group || group.userId !== userId) throw new Error("Group not found");
    }

    let updated = 0;
    let skipped = 0;

    for (const threadId of threadIds) {
      const thread = await ctx.db.get("threads", threadId);
      if (!thread || thread.userId !== userId) {
        skipped += 1;
        continue;
      }

      const settled = thread.settled === true;
      const finished = thread.status === "complete" || thread.status === "error";

      if (action.type === "pin") {
        // Settling unpins a thread, so pinning one that stays settled would have no visible effect.
        if (thread.pinned === action.pinned || (action.pinned && settled)) {
          skipped += 1;
          continue;
        }
        await ctx.db.patch("threads", threadId, { pinned: action.pinned });
      } else if (action.type === "settle") {
        if (settled || !finished) {
          skipped += 1;
          continue;
        }
        await ctx.db.patch("threads", threadId, { pinned: false, settled: true });
      } else if (action.type === "unsettle") {
        if (!settled) {
          skipped += 1;
          continue;
        }
        await ctx.db.patch("threads", threadId, { settled: false });
      } else {
        if (thread.groupId === action.groupId) {
          skipped += 1;
          continue;
        }
        await ctx.db.patch("threads", threadId, { groupId: action.groupId });
      }

      updated += 1;
    }

    return { updated, skipped };
  },
});

export const getThreadTitle = authenticatedQuery({
  args: { threadId: v.optional(v.id("threads")) },
  handler: async (ctx, args) => {
    const user = ctx.user;
    if (!args.threadId) {
      return {
        title: null,
        groupId: null,
        groupTitle: null,
        pinned: false,
        settled: false,
        isShared: false,
      };
    }

    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) {
      return {
        title: null,
        groupId: null,
        groupTitle: null,
        pinned: false,
        settled: false,
        isShared: false,
      };
    }
    if (thread.userId !== user.userId) {
      return {
        title: null,
        groupId: null,
        groupTitle: null,
        pinned: false,
        settled: false,
        isShared: false,
      };
    }

    const [group, threadShare] = await Promise.all([
      thread.groupId ? ctx.db.get("groups", thread.groupId) : null,
      ctx.db
        .query("threadShares")
        .withIndex("by_threadId", (q) => q.eq("threadId", thread._id))
        .unique(),
    ]);

    return {
      title: thread.title,
      groupId: group?.userId === user.userId ? group._id : null,
      groupTitle: group?.userId === user.userId ? group.title : null,
      pinned: thread.pinned,
      settled: thread.settled === true,
      isShared: threadShare !== null,
    };
  },
});

export const getThreadPageMeta = authenticatedUserIdQuery({
  args: { threadId: v.id("threads") },
  handler: async (ctx, args) => {
    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) throw new Error("Thread not found");
    if (thread.userId !== ctx.userId) throw new Error("Not authorized");

    const [group, threadShare] = await Promise.all([
      thread.groupId ? ctx.db.get("groups", thread.groupId) : null,
      ctx.db
        .query("threadShares")
        .withIndex("by_threadId", (q) => q.eq("threadId", thread._id))
        .unique(),
    ]);

    return {
      title: thread.title,
      groupId: group?.userId === ctx.userId ? group._id : null,
      groupTitle: group?.userId === ctx.userId ? group.title : null,
      pinned: thread.pinned,
      settled: thread.settled === true,
      isShared: threadShare !== null,
      status: thread.status,
      updatedAt: thread.updatedAt,
      lastViewedAt: thread.lastViewedAt ?? null,
      latestModel: thread.latestModel,
      latestModelParams: thread.latestModelParams,
    };
  },
});

export const updateThreadTitle = authenticatedMutation({
  args: {
    threadId: v.id("threads"),
    title: v.string(),
    // A regenerated title passes its `beginTitleRegeneration` token, and saves only while that regeneration is
    // still the latest: a rename or a newer regeneration since then wins.
    regenerationToken: v.optional(v.string()),
  },
  // False when a regenerated title was dropped because something newer took over.
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const user = ctx.user;

    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) throw new Error("Thread not found");
    if (thread.userId !== user.userId) throw new Error("Not authorized");
    if (args.regenerationToken !== undefined && thread.titleRegeneration?.token !== args.regenerationToken) {
      return false;
    }

    // A saved title ends any regeneration in flight, so a failing one can't roll back over it.
    await ctx.db.patch(args.threadId, { title: args.title, titleRegeneration: undefined });
    return true;
  },
});

const TITLE_REGENERATION_PLACEHOLDER = "Regenerating...";

/**
 * Shows the placeholder while a title is generated and returns a token for `rollbackTitleRegeneration`.
 * Overlapping regenerations share the title from before the first of them, and only the latest one may roll
 * back, so a failure never restores the placeholder or overwrites a title saved since.
 */
export const beginTitleRegeneration = authenticatedMutation({
  // The title the caller read before preparing, so a rename saved meanwhile isn't replaced.
  args: { threadId: v.id("threads"), expectedTitle: v.string() },
  // Null when the title changed since the caller read it.
  returns: v.nullable(v.string()),
  handler: async (ctx, args) => {
    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) throw new Error("Thread not found");
    if (thread.userId !== ctx.user.userId) throw new Error("Not authorized");
    if (thread.title !== args.expectedTitle) return null;

    const token = crypto.randomUUID();
    await ctx.db.patch(args.threadId, {
      title: TITLE_REGENERATION_PLACEHOLDER,
      titleRegeneration: { token, previousTitle: thread.titleRegeneration?.previousTitle ?? thread.title },
    });
    return token;
  },
});

/** Puts back the title from before a failed regeneration, unless a newer regeneration or title took over. */
export const rollbackTitleRegeneration = authenticatedMutation({
  args: { threadId: v.id("threads"), token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread || thread.userId !== ctx.user.userId) return null;
    if (thread.titleRegeneration?.token !== args.token) return null;

    await ctx.db.patch(args.threadId, {
      title: thread.titleRegeneration.previousTitle,
      titleRegeneration: undefined,
    });
    return null;
  },
});

export const deleteThread = authenticatedMutation({
  args: { threadId: v.id("threads"), deleteAttachments: v.boolean() },
  handler: async (ctx, args) => {
    const user = ctx.user;

    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) throw new Error("Thread not found");
    if (thread.userId !== user.userId) throw new Error("Not authorized");
    if (thread.status === "pending" || thread.status === "streaming") {
      throw new Error("Cannot delete a thread while it is streaming");
    }

    await ctx.db.delete(args.threadId);

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_threadId", (q) => q.eq("threadId", args.threadId))
      .collect();

    // The thread is already deleted, so there is no message count left to keep in step.
    for (const message of messages) {
      await ctx.rawDb.delete("messages", message._id);
    }

    if (args.deleteAttachments) {
      const attachments = messages
        .flatMap((message) => message.attachments ?? [])
        .filter(Boolean);

      for (const attachmentId of attachments) {
        await ctx.db.delete(attachmentId);
      }
    }
  },
});

export const pinThread = authenticatedMutation({
  args: { threadId: v.id("threads"), pinned: v.boolean() },
  handler: async (ctx, args) => {
    const user = ctx.user;

    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) throw new Error("Thread not found");
    if (thread.userId !== user.userId) throw new Error("Not authorized");

    await ctx.db.patch(args.threadId, { pinned: args.pinned });
  },
});

export const settleThread = authenticatedMutation({
  args: { threadId: v.id("threads") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = ctx.user;

    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) throw new Error("Thread not found");
    if (thread.userId !== user.userId) throw new Error("Not authorized");
    if (thread.status !== "complete" && thread.status !== "error") {
      throw new Error("Only completed or failed threads can be settled");
    }

    await ctx.db.patch(args.threadId, { pinned: false, settled: true });
    return null;
  },
});

export const settleInactiveThreads = authenticatedMutation({
  args: {
    before: v.number(),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({
    settledCount: v.number(),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const user = ctx.user;
    const pageResult = await ctx.db
      .query("threads")
      .withIndex("by_userId_updatedAt", (q) => q.eq("userId", user.userId).lte("updatedAt", args.before))
      .paginate({
        numItems: SETTLE_INACTIVE_THREADS_PAGE_SIZE,
        cursor: args.cursor,
      });

    let settledCount = 0;

    for (const thread of pageResult.page) {
      if (thread.settled !== true && (thread.status === "complete" || thread.status === "error")) {
        await ctx.db.patch(thread._id, { pinned: false, settled: true });
        settledCount += 1;
      }
    }

    return {
      settledCount,
      isDone: pageResult.isDone,
      continueCursor: pageResult.isDone ? null : pageResult.continueCursor,
    };
  },
});

export const autoSettleInactiveThreads = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const users = await ctx.db.query("users").paginate({
      numItems: AUTO_SETTLE_USERS_PAGE_SIZE,
      cursor: args.cursor,
    });

    for (const user of users.page) {
      const autoSettleDays = user.preferences.threads?.autoSettleDays ?? 0;
      if (!Number.isInteger(autoSettleDays) || autoSettleDays < 1 || autoSettleDays > 90) continue;

      await ctx.scheduler.runAfter(0, internal.functions.threads.autoSettleInactiveThreadsForUser, {
        userId: user.userId,
        cursor: null,
      });
    }

    if (!users.isDone) {
      await ctx.scheduler.runAfter(0, internal.functions.threads.autoSettleInactiveThreads, {
        cursor: users.continueCursor,
      });
    }

    return null;
  },
});

export const autoSettleInactiveThreadsForUser = internalMutation({
  args: {
    userId: v.string(),
    cursor: v.union(v.string(), v.null()),
    before: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    const autoSettleDays = user?.preferences.threads?.autoSettleDays ?? 0;
    if (!Number.isInteger(autoSettleDays) || autoSettleDays < 1 || autoSettleDays > 90) return null;

    const inactiveBefore = Date.now() - autoSettleDays * DAY_MS;
    // Continuation cursors require the same query bounds on every page.
    const before = args.before ?? inactiveBefore;
    const threads = await ctx.db
      .query("threads")
      .withIndex("by_userId_updatedAt", (q) => q.eq("userId", args.userId).lte("updatedAt", before))
      .paginate({
        numItems: SETTLE_INACTIVE_THREADS_PAGE_SIZE,
        cursor: args.cursor,
      });

    for (const thread of threads.page) {
      if (
        thread.updatedAt <= inactiveBefore &&
        thread.settled !== true &&
        // Pinned threads are only settled when the user does it by hand.
        thread.pinned !== true &&
        (thread.status === "complete" || thread.status === "error")
      ) {
        await ctx.db.patch(thread._id, { settled: true });
      }
    }

    if (!threads.isDone) {
      await ctx.scheduler.runAfter(0, internal.functions.threads.autoSettleInactiveThreadsForUser, {
        userId: args.userId,
        cursor: threads.continueCursor,
        before,
      });
    }

    return null;
  },
});

export const unsettleThread = authenticatedMutation({
  args: { threadId: v.id("threads") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = ctx.user;

    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) throw new Error("Thread not found");
    if (thread.userId !== user.userId) throw new Error("Not authorized");

    await ctx.db.patch(args.threadId, { settled: false });
    return null;
  },
});

export const getThreadTitleWithoutSession = query({
  args: { threadId: v.id("threads") },
  handler: async (ctx, args) => {
    const thread = await ctx.db.get(args.threadId);
    if (!thread) return { title: null, pinned: false, isShared: false };

    const threadShare = await ctx.db
      .query("threadShares")
      .withIndex("by_threadId", (q) => q.eq("threadId", thread._id))
      .unique();

    return { title: thread.title, pinned: thread.pinned, isShared: threadShare !== null };
  },
});
