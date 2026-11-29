/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "./_generated/api";
import { backfillThreadMessageCount } from "./migrations";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { DEFAULT_USER_PREFERENCES } from "./functions/users";
import schema from "./schema";
import { adjustThreadCounts, triggers } from "./triggers";

const modules = import.meta.glob("./**/*.ts");
const USER_ID = "user_thread_library_test";
const OTHER_USER_ID = "user_thread_library_other";

function setup() {
  return convexTest(schema, modules).withIdentity({ subject: USER_ID });
}

async function insertUser(t: ReturnType<typeof setup>): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.db.insert("users", {
      userId: USER_ID,
      username: null,
      emailAddress: null,
      imageUrl: null,
      preferences: DEFAULT_USER_PREFERENCES,
    });
  });
}

async function insertThread(
  t: ReturnType<typeof setup>,
  overrides: {
    userId?: string;
    status?: "pending" | "streaming" | "complete" | "error";
    settled?: boolean;
    pinned?: boolean;
    groupId?: Id<"groups"> | null;
    messageCount?: number;
    attachmentCount?: number;
  } = {},
): Promise<Id<"threads">> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert("threads", {
      title: "Library test thread",
      userId: overrides.userId ?? USER_ID,
      updatedAt: Date.now(),
      pinned: overrides.pinned ?? false,
      settled: overrides.settled ?? false,
      latestModel: "test/model",
      latestModelParams: { effort: "medium", webSearch: false, profile: null },
      groupId: overrides.groupId ?? null,
      status: overrides.status ?? "complete",
      messageCount: overrides.messageCount,
      attachmentCount: overrides.attachmentCount,
    });
  });
}

function insertMessage(
  ctx: MutationCtx,
  threadId: Id<"threads">,
  attachments: Array<Id<"attachments">> = [],
) {
  const now = Date.now();
  return ctx.db.insert("messages", {
    threadId,
    userId: USER_ID,
    messageId: crypto.randomUUID(),
    parts: [],
    status: "complete",
    role: "user",
    attachments,
    createdAt: now,
    updatedAt: now,
  });
}

function insertAttachment(ctx: MutationCtx, threadId: Id<"threads">, name: string) {
  return ctx.db.insert("attachments", {
    id: name,
    name,
    size: 1,
    type: "image",
    source: "user",
    mimeType: "image/png",
    path: name,
    userId: USER_ID,
    threadId,
  });
}

async function getCounts(t: ReturnType<typeof setup>, threadId: Id<"threads">) {
  const thread = await t.run((ctx) => ctx.db.get(threadId));
  return { messages: thread?.messageCount, attachments: thread?.attachmentCount };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("thread message count trigger", () => {
  test("counts inserted and deleted messages on threads that already have a count", async () => {
    const t = setup();
    const threadId = await insertThread(t, { messageCount: 0 });

    const messageId = await t.run(async (rawCtx) => {
      const ctx = triggers.wrapDB(rawCtx);
      await insertMessage(ctx, threadId);
      return await insertMessage(ctx, threadId);
    });
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.messageCount).toBe(2);

    await t.run(async (rawCtx) => {
      await triggers.wrapDB(rawCtx).db.delete(messageId);
    });
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.messageCount).toBe(1);
  });

  test("counts the files on inserted, edited and deleted messages", async () => {
    const t = setup();
    const threadId = await insertThread(t, { messageCount: 0, attachmentCount: 0 });

    const messageId = await t.run(async (rawCtx) => {
      const ctx = triggers.wrapDB(rawCtx);
      const first = await insertAttachment(ctx, threadId, "a.png");
      const second = await insertAttachment(ctx, threadId, "b.png");
      return await insertMessage(ctx, threadId, [first, second]);
    });
    expect(await getCounts(t, threadId)).toEqual({ messages: 1, attachments: 2 });

    await t.run(async (rawCtx) => {
      await triggers.wrapDB(rawCtx).db.patch(messageId, { attachments: [] });
    });
    expect(await getCounts(t, threadId)).toEqual({ messages: 1, attachments: 0 });

    await t.run(async (rawCtx) => {
      const ctx = triggers.wrapDB(rawCtx);
      const third = await insertAttachment(ctx, threadId, "c.png");
      await ctx.db.patch(messageId, { attachments: [third] });
      await ctx.db.delete(messageId);
    });
    expect(await getCounts(t, threadId)).toEqual({ messages: 0, attachments: 0 });
  });

  test("leaves threads that are not backfilled yet for the migration", async () => {
    const t = setup();
    const threadId = await insertThread(t);

    await t.run(async (rawCtx) => {
      await insertMessage(triggers.wrapDB(rawCtx), threadId);
    });

    expect((await t.run((ctx) => ctx.db.get(threadId)))?.messageCount).toBeUndefined();
  });
});

describe("message counts through the real mutations", () => {
  test("a new thread starts at zero and counts messages added by an authenticated mutation", async () => {
    const t = setup();
    await insertUser(t);

    const threadId = await t.mutation(api.functions.threads.createThread, {
      groupId: null,
      latestModel: "test/model",
      latestModelParams: { effort: "medium", webSearch: false, profile: null },
    });
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.messageCount).toBe(0);

    await t.mutation(api.functions.messages.addMessagesToThread, {
      threadId,
      messages: [
        {
          messageId: "user-1",
          role: "user",
          status: "complete",
          parts: [{ type: "text", text: "Hi" }],
          attachments: [],
        },
        { messageId: "assistant-1", role: "assistant", status: "pending", parts: [], attachments: [] },
      ],
    });
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.messageCount).toBe(2);
  });

  test("deleting a thread removes its messages", async () => {
    const t = setup();
    await insertUser(t);
    const threadId = await insertThread(t, { messageCount: 2 });
    await t.run(async (ctx) => {
      await insertMessage(ctx, threadId);
      await insertMessage(ctx, threadId);
    });

    await t.mutation(api.functions.threads.deleteThread, { threadId, deleteAttachments: false });

    const remaining = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
        .collect(),
    );
    expect(remaining).toHaveLength(0);
  });

  test("deleting part of a thread lowers its counts", async () => {
    const t = setup();
    await insertUser(t);

    const threadId = await t.mutation(api.functions.threads.createThread, {
      groupId: null,
      latestModel: "test/model",
      latestModelParams: { effort: "medium", webSearch: false, profile: null },
    });
    const attachmentId = await t.run((ctx) => insertAttachment(ctx, threadId, "a.png"));
    await t.mutation(api.functions.messages.addMessagesToThread, {
      threadId,
      messages: [
        {
          messageId: "user-1",
          role: "user",
          status: "complete",
          parts: [{ type: "text", text: "Hi" }],
          attachments: [],
        },
        { messageId: "assistant-1", role: "assistant", status: "complete", parts: [], attachments: [] },
      ],
    });
    await t.mutation(api.functions.messages.addMessagesToThread, {
      threadId,
      messages: [
        {
          messageId: "user-2",
          role: "user",
          status: "complete",
          parts: [{ type: "text", text: "Look" }],
          attachments: [attachmentId],
        },
        { messageId: "assistant-2", role: "assistant", status: "complete", parts: [], attachments: [] },
      ],
    });
    await t.run((ctx) => ctx.db.patch(threadId, { status: "complete" }));
    expect(await getCounts(t, threadId)).toEqual({ messages: 4, attachments: 1 });

    const secondTurn = await t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
        .filter((q) => q.eq(q.field("messageId"), "user-2"))
        .unique(),
    );
    if (!secondTurn) throw new Error("Missing the second turn");

    await t.mutation(api.functions.messages.deleteMessageAndBelow, {
      threadId,
      messageId: secondTurn._id,
      deleteAttachments: false,
    });
    expect(await getCounts(t, threadId)).toEqual({ messages: 2, attachments: 0 });
  });

  test("a branch starts with the counts of the messages it copied", async () => {
    const t = setup();
    await insertUser(t);

    const threadId = await insertThread(t, { messageCount: 2, attachmentCount: 1 });
    const assistantId = await t.run(async (ctx) => {
      const attachmentId = await insertAttachment(ctx, threadId, "a.png");
      await insertMessage(ctx, threadId, [attachmentId]);
      const now = Date.now();
      return await ctx.db.insert("messages", {
        threadId,
        userId: USER_ID,
        messageId: crypto.randomUUID(),
        parts: [],
        status: "complete",
        role: "assistant",
        attachments: [],
        createdAt: now,
        updatedAt: now,
      });
    });

    const branchId = await t.mutation(api.functions.threads.branchThread, {
      threadId,
      assistantMessageId: assistantId,
    });
    expect(await getCounts(t, branchId)).toEqual({ messages: 2, attachments: 1 });

    const library = await t.query(api.functions.threads.listThreadLibrary, {});
    expect(library.threadChunks.flat().find((row) => row._id === branchId)).toMatchObject({
      messageCount: 2,
      attachmentCount: 1,
    });
  });

  test("the backfill counts long threads a page at a time and leaves counted ones alone", async () => {
    vi.useFakeTimers();
    const t = setup();
    const legacy = await insertThread(t);
    const counted = await insertThread(t, { messageCount: 7, attachmentCount: 3 });
    await t.run(async (ctx) => {
      const attachmentId = await insertAttachment(ctx, legacy, "a.png");
      await insertMessage(ctx, legacy, [attachmentId]);
      // More than one page of messages.
      for (let index = 0; index < 300; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- Test setup; order doesn't matter.
        await insertMessage(ctx, legacy);
      }
      await insertMessage(ctx, counted);
    });

    await t.run(async (ctx) => {
      const threads = await Promise.all([legacy, counted].map((id) => ctx.db.get(id)));
      await Promise.all(
        threads.flatMap((thread) => (thread ? [backfillThreadMessageCount(ctx, thread)] : [])),
      );
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await getCounts(t, legacy)).toEqual({ messages: 301, attachments: 1 });
    expect(await getCounts(t, counted)).toEqual({ messages: 7, attachments: 3 });
  });
  test("the backfill keeps its totals right when counted messages are deleted mid-count", async () => {
    vi.useFakeTimers();
    const t = setup();
    const threadId = await insertThread(t);
    const early = await t.run(async (ctx) => {
      const attachmentId = await insertAttachment(ctx, threadId, "a.png");
      const first = await insertMessage(ctx, threadId, [attachmentId]);
      for (let index = 0; index < 299; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- Test setup; order doesn't matter.
        await insertMessage(ctx, threadId);
      }
      return first;
    });

    // Count the first page only; the next page waits on the scheduler.
    await t.mutation(internal.migrations.countThreadMessagesPage, { threadId });
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.messageCountBackfill).toMatchObject({
      messages: 256,
      attachments: 1,
    });

    await t.run(async (rawCtx) => {
      const ctx = triggers.wrapDB(rawCtx);
      await ctx.db.delete(early);
      await insertMessage(ctx, threadId);
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const thread = await t.run((ctx) => ctx.db.get(threadId));
    expect({ messages: thread?.messageCount, attachments: thread?.attachmentCount }).toEqual({
      messages: 300,
      attachments: 0,
    });
    expect(thread?.messageCountBackfill).toBeUndefined();
  });
});

describe("listThreadLibrary", () => {
  test("drops links to parent threads that were deleted", async () => {
    const t = setup();
    await insertUser(t);
    const parent = await insertThread(t);
    const branch = await t.run(async (ctx) => {
      const id = await ctx.db.insert("threads", {
        title: "Branch",
        userId: USER_ID,
        updatedAt: Date.now(),
        pinned: false,
        settled: false,
        latestModel: "test/model",
        latestModelParams: { effort: "medium", webSearch: false, profile: null },
        groupId: null,
        status: "complete",
        branchedFrom: parent,
      });
      return id;
    });

    let library = await t.query(api.functions.threads.listThreadLibrary, {});
    expect(library.threadChunks.flat().find((row) => row._id === branch)?.branchedFrom).toBe(parent);

    await t.run((ctx) => ctx.db.delete(parent));
    library = await t.query(api.functions.threads.listThreadLibrary, {});
    expect(library.threadChunks.flat().find((row) => row._id === branch)?.branchedFrom).toBeUndefined();
  });

  test("returns only the user's threads with their counts, shares and groups", async () => {
    const t = setup();
    await insertUser(t);

    const groupId = await t.run((ctx) => ctx.db.insert("groups", { title: "Work", userId: USER_ID }));
    const threadId = await insertThread(t, { groupId, messageCount: 4, attachmentCount: 2 });
    const legacyThreadId = await insertThread(t);
    const halfCountedThreadId = await insertThread(t, { messageCount: 3 });
    await insertThread(t, { userId: OTHER_USER_ID });

    await t.run(async (ctx) => {
      await ctx.db.insert("threadShares", {
        threadId,
        ownerUserId: USER_ID,
        shareId: "share",
        visibility: "public",
        mode: "live",
        allowedEmails: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    });

    const library = await t.query(api.functions.threads.listThreadLibrary, {});
    const threads = library.threadChunks.flat();

    expect(library.groups).toEqual([{ _id: groupId, title: "Work" }]);
    expect(threads).toHaveLength(3);
    expect(threads.find((row) => row._id === threadId)).toMatchObject({
      groupId,
      messageCount: 4,
      attachmentCount: 2,
      shared: true,
    });
    expect(threads.find((row) => row._id === legacyThreadId)).toMatchObject({
      messageCount: null,
      attachmentCount: null,
      shared: false,
    });
    // A thread counted before attachments were stored waits for the backfill like any other.
    expect(threads.find((row) => row._id === halfCountedThreadId)).toMatchObject({
      messageCount: null,
      attachmentCount: null,
    });
  });
});

describe("updateThreadsInBulk", () => {
  test("settles only finished threads and skips the rest", async () => {
    const t = setup();
    await insertUser(t);

    const complete = await insertThread(t, { pinned: true });
    const streaming = await insertThread(t, { status: "streaming" });
    const alreadySettled = await insertThread(t, { settled: true });
    const foreign = await insertThread(t, { userId: OTHER_USER_ID });

    const result = await t.mutation(api.functions.threads.updateThreadsInBulk, {
      threadIds: [complete, streaming, alreadySettled, foreign],
      action: { type: "settle" },
    });

    expect(result).toEqual({ updated: 1, skipped: 3 });
    expect(await t.run((ctx) => ctx.db.get(complete))).toMatchObject({ settled: true, pinned: false });
    expect(await t.run((ctx) => ctx.db.get(streaming))).toMatchObject({ settled: false });
    expect(await t.run((ctx) => ctx.db.get(foreign))).toMatchObject({ settled: false });
  });

  test("moves threads into a group the user owns and rejects other users' groups", async () => {
    const t = setup();
    await insertUser(t);

    const groupId = await t.run((ctx) => ctx.db.insert("groups", { title: "Mine", userId: USER_ID }));
    const otherGroupId = await t.run((ctx) =>
      ctx.db.insert("groups", { title: "Theirs", userId: OTHER_USER_ID }),
    );
    const threadId = await insertThread(t);

    await expect(
      t.mutation(api.functions.threads.updateThreadsInBulk, {
        threadIds: [threadId],
        action: { type: "move", groupId: otherGroupId },
      }),
    ).rejects.toThrow("Group not found");

    const result = await t.mutation(api.functions.threads.updateThreadsInBulk, {
      threadIds: [threadId],
      action: { type: "move", groupId },
    });

    expect(result).toEqual({ updated: 1, skipped: 0 });
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.groupId).toBe(groupId);
  });

  test("does not pin settled threads", async () => {
    const t = setup();
    await insertUser(t);

    const settled = await insertThread(t, { settled: true });
    const active = await insertThread(t);

    const result = await t.mutation(api.functions.threads.updateThreadsInBulk, {
      threadIds: [settled, active],
      action: { type: "pin", pinned: true },
    });

    expect(result).toEqual({ updated: 1, skipped: 1 });
    expect((await t.run((ctx) => ctx.db.get(active)))?.pinned).toBe(true);
    expect((await t.run((ctx) => ctx.db.get(settled)))?.pinned).toBe(false);
  });
});

/** Starts a regeneration from the title as it is now, as the server route does after reading it. */
async function beginRegeneration(t: ReturnType<typeof setup>, threadId: Id<"threads">): Promise<string> {
  const thread = await t.run((ctx) => ctx.db.get(threadId));
  if (!thread) throw new Error("Missing thread");
  const token = await t.mutation(api.functions.threads.beginTitleRegeneration, {
    threadId,
    expectedTitle: thread.title,
  });
  if (token === null) throw new Error("The title changed");
  return token;
}

describe("title regeneration", () => {
  test("doesn't start over a rename saved after the caller read the title", async () => {
    const t = setup();
    await insertUser(t);
    const threadId = await insertThread(t);

    await t.mutation(api.functions.threads.updateThreadTitle, { threadId, title: "Manual" });
    const token = await t.mutation(api.functions.threads.beginTitleRegeneration, {
      threadId,
      expectedTitle: "Library test thread",
    });

    expect(token).toBeNull();
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.title).toBe("Manual");
  });

  test("reports whether a regenerated title was saved", async () => {
    const t = setup();
    await insertUser(t);
    const threadId = await insertThread(t);

    const stale = await beginRegeneration(t, threadId);
    const latest = await beginRegeneration(t, threadId);
    expect(
      await t.mutation(api.functions.threads.updateThreadTitle, {
        threadId,
        title: "Old",
        regenerationToken: stale,
      }),
    ).toBe(false);
    expect(
      await t.mutation(api.functions.threads.updateThreadTitle, {
        threadId,
        title: "New",
        regenerationToken: latest,
      }),
    ).toBe(true);
  });

  test("a failed regeneration puts back the title from before it", async () => {
    const t = setup();
    await insertUser(t);
    const threadId = await insertThread(t);

    const token = await beginRegeneration(t, threadId);
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.title).toBe("Regenerating...");

    await t.mutation(api.functions.threads.rollbackTitleRegeneration, { threadId, token });
    const thread = await t.run((ctx) => ctx.db.get(threadId));
    expect(thread?.title).toBe("Library test thread");
    expect(thread?.titleRegeneration).toBeUndefined();
  });

  test("an older failure never rolls back over a newer title or regeneration", async () => {
    const t = setup();
    await insertUser(t);
    const threadId = await insertThread(t);
    const title = async () => (await t.run((ctx) => ctx.db.get(threadId)))?.title;

    // A starts, B overlaps and succeeds, C starts from B's title, then A and C fail in turn.
    const tokenA = await beginRegeneration(t, threadId);
    await beginRegeneration(t, threadId);
    await t.mutation(api.functions.threads.updateThreadTitle, { threadId, title: "New" });
    const tokenC = await beginRegeneration(t, threadId);

    await t.mutation(api.functions.threads.rollbackTitleRegeneration, { threadId, token: tokenA });
    expect(await title()).toBe("Regenerating...");

    await t.mutation(api.functions.threads.rollbackTitleRegeneration, { threadId, token: tokenC });
    expect(await title()).toBe("New");
  });

  test("a stale regeneration's result doesn't replace a rename or a newer regeneration", async () => {
    const t = setup();
    await insertUser(t);
    const threadId = await insertThread(t);
    const title = async () => (await t.run((ctx) => ctx.db.get(threadId)))?.title;

    const tokenA = await beginRegeneration(t, threadId);
    await t.mutation(api.functions.threads.updateThreadTitle, { threadId, title: "Manual" });
    await t.mutation(api.functions.threads.updateThreadTitle, {
      threadId,
      title: "Generated A",
      regenerationToken: tokenA,
    });
    expect(await title()).toBe("Manual");

    const tokenB = await beginRegeneration(t, threadId);
    const tokenC = await beginRegeneration(t, threadId);
    await t.mutation(api.functions.threads.updateThreadTitle, {
      threadId,
      title: "Generated C",
      regenerationToken: tokenC,
    });
    await t.mutation(api.functions.threads.updateThreadTitle, {
      threadId,
      title: "Generated B",
      regenerationToken: tokenB,
    });
    expect(await title()).toBe("Generated C");
  });

  test("overlapping regenerations that both fail end on the original title", async () => {
    const t = setup();
    await insertUser(t);
    const threadId = await insertThread(t);

    const tokenA = await beginRegeneration(t, threadId);
    const tokenB = await beginRegeneration(t, threadId);
    await t.mutation(api.functions.threads.rollbackTitleRegeneration, { threadId, token: tokenA });
    await t.mutation(api.functions.threads.rollbackTitleRegeneration, { threadId, token: tokenB });

    expect((await t.run((ctx) => ctx.db.get(threadId)))?.title).toBe("Library test thread");
  });
});

describe("backfill boundary", () => {
  test("a change at the boundary timestamp restarts the count, which still ends exact", async () => {
    vi.useFakeTimers();
    const t = setup();
    const threadId = await insertThread(t);
    const boundary = await t.run(async (ctx) => {
      await insertMessage(ctx, threadId);
      return await insertMessage(ctx, threadId);
    });

    await t.run(async (ctx) => {
      const message = await ctx.db.get(boundary);
      if (!message) throw new Error("Missing message");
      await ctx.db.patch(threadId, {
        messageCountBackfill: {
          cursor: "unused",
          countedThrough: message._creationTime,
          messages: 2,
          attachments: 0,
        },
      });
      await adjustThreadCounts(ctx.db, threadId, [
        { creationTime: message._creationTime, messages: -1, attachments: 0 },
      ]);
      await ctx.db.delete(boundary);
    });
    expect((await t.run((ctx) => ctx.db.get(threadId)))?.messageCountBackfill).toBeUndefined();

    await t.mutation(internal.migrations.countThreadMessagesPage, { threadId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await getCounts(t, threadId)).toEqual({ messages: 1, attachments: 0 });
  });
});
