import { customCtx, customMutation } from "convex-helpers/server/customFunctions";
import { Triggers } from "convex-helpers/server/triggers";

import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { internalMutation as rawInternalMutation, type MutationCtx } from "./_generated/server";

export const triggers = new Triggers<DataModel>();

export type ThreadCountDelta = { messages: number; attachments: number };
type ThreadCountPatch = Partial<Pick<Doc<"threads">, "messageCount" | "attachmentCount">>;

/**
 * Moves a thread's stored counts by `delta`. A count that isn't stored yet is left alone:
 * the `backfillThreadMessageCounts` migration counts it from scratch, so adjusting it here would double count.
 */
export async function adjustThreadCounts(
  db: MutationCtx["db"],
  threadId: Id<"threads">,
  delta: ThreadCountDelta,
): Promise<void> {
  if (delta.messages === 0 && delta.attachments === 0) return;

  const thread = await db.get("threads", threadId);
  if (!thread) return;

  const patch: ThreadCountPatch = {};
  if (delta.messages !== 0 && thread.messageCount !== undefined) {
    patch.messageCount = Math.max(0, thread.messageCount + delta.messages);
  }
  if (delta.attachments !== 0 && thread.attachmentCount !== undefined) {
    patch.attachmentCount = Math.max(0, thread.attachmentCount + delta.attachments);
  }
  if (patch.messageCount === undefined && patch.attachmentCount === undefined) return;

  await db.patch("threads", threadId, patch);
}

// Keeps `threads.messageCount` and `threads.attachmentCount` in step with every message written through a
// wrapped mutation, so the thread library can sort and filter by them without reading each thread's messages.
// The attachment count is the number of files the thread's messages show, which includes files a branch
// copied from its parent.
triggers.register("messages", async (ctx, change) => {
  if (change.operation === "insert") {
    await adjustThreadCounts(ctx.db, change.newDoc.threadId, {
      messages: 1,
      attachments: change.newDoc.attachments.length,
    });
    return;
  }

  if (change.operation === "delete") {
    await adjustThreadCounts(ctx.db, change.oldDoc.threadId, {
      messages: -1,
      attachments: -change.oldDoc.attachments.length,
    });
    return;
  }

  const attachments = change.newDoc.attachments.length - change.oldDoc.attachments.length;
  await adjustThreadCounts(ctx.db, change.newDoc.threadId, { messages: 0, attachments });
});

// `rawDb` skips triggers. Bulk message writes use it, because the wrapped writer reads each document it
// writes and the trigger reads the thread, and on a long thread those reads can pass the transaction limit.
// Code that uses it must keep the thread's counts right itself, with `adjustThreadCounts` or by setting them.
export function withTriggers(ctx: MutationCtx) {
  return { ...triggers.wrapDB(ctx), rawDb: ctx.db };
}

/** Internal mutations that write messages must use this, so triggers run. `authenticatedMutation` wraps itself. */
export const internalMutation = customMutation(rawInternalMutation, customCtx(withTriggers));
