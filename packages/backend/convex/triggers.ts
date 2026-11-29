import { customCtx, customMutation } from "convex-helpers/server/customFunctions";
import { Triggers } from "convex-helpers/server/triggers";

import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { internalMutation as rawInternalMutation, type MutationCtx } from "./_generated/server";

export const triggers = new Triggers<DataModel>();

/** How one message write moves its thread's counts. */
export type ThreadCountChange = {
  creationTime: number;
  messages: number;
  attachments: number;
};
type ThreadCountPatch = Partial<
  Pick<Doc<"threads">, "messageCount" | "attachmentCount" | "messageCountBackfill">
>;

/**
 * Applies message writes to a thread's stored counts. A count that isn't stored yet is left alone, because the
 * `backfillThreadMessageCounts` migration counts it from scratch. While that backfill is running, changes to
 * messages it has already counted correct its running totals instead; later messages it will still reach.
 */
export async function adjustThreadCounts(
  db: MutationCtx["db"],
  threadId: Id<"threads">,
  changes: ReadonlyArray<ThreadCountChange>,
): Promise<void> {
  const relevant = changes.filter((change) => change.messages !== 0 || change.attachments !== 0);
  if (relevant.length === 0) return;

  const thread = await db.get("threads", threadId);
  if (!thread) return;

  const sum = (list: ReadonlyArray<ThreadCountChange>, key: "messages" | "attachments") =>
    list.reduce((total, change) => total + change[key], 0);

  const patch: ThreadCountPatch = {};
  const messages = sum(relevant, "messages");
  const attachments = sum(relevant, "attachments");
  if (messages !== 0 && thread.messageCount !== undefined) {
    patch.messageCount = Math.max(0, thread.messageCount + messages);
  }
  if (attachments !== 0 && thread.attachmentCount !== undefined) {
    patch.attachmentCount = Math.max(0, thread.attachmentCount + attachments);
  }

  const progress = thread.messageCountBackfill;
  if (progress) {
    // Messages sharing the boundary timestamp (possible in imported data) may sit on either side of the
    // saved cursor, so a change to one can't be placed. Restart the count instead; it's rare and stays exact.
    if (relevant.some((change) => change.creationTime === progress.countedThrough)) {
      patch.messageCountBackfill = undefined;
    } else {
      const counted = relevant.filter((change) => change.creationTime < progress.countedThrough);
      if (counted.length > 0) {
        patch.messageCountBackfill = {
          ...progress,
          messages: Math.max(0, progress.messages + sum(counted, "messages")),
          attachments: Math.max(0, progress.attachments + sum(counted, "attachments")),
        };
      }
    }
  }

  if (Object.keys(patch).length === 0) return;
  await db.patch("threads", threadId, patch);
}

// Keeps `threads.messageCount` and `threads.attachmentCount` in step with every message written through a
// wrapped mutation, so the thread library can sort and filter by them without reading each thread's messages.
// The attachment count is the number of files the thread's messages show, which includes files a branch
// copied from its parent.
triggers.register("messages", async (ctx, change) => {
  if (change.operation === "insert") {
    await adjustThreadCounts(ctx.db, change.newDoc.threadId, [
      {
        creationTime: change.newDoc._creationTime,
        messages: 1,
        attachments: change.newDoc.attachments.length,
      },
    ]);
    return;
  }

  if (change.operation === "delete") {
    await adjustThreadCounts(ctx.db, change.oldDoc.threadId, [
      {
        creationTime: change.oldDoc._creationTime,
        messages: -1,
        attachments: -change.oldDoc.attachments.length,
      },
    ]);
    return;
  }

  const attachments = change.newDoc.attachments.length - change.oldDoc.attachments.length;
  await adjustThreadCounts(ctx.db, change.newDoc.threadId, [
    { creationTime: change.newDoc._creationTime, messages: 0, attachments },
  ]);
});

// `rawDb` skips triggers. Bulk message writes use it, because the wrapped writer reads each document it
// writes and the trigger reads the thread, and on a long thread those reads can pass the transaction limit.
// Code that uses it must keep the thread's counts right itself, with `adjustThreadCounts` or by setting them.
export function withTriggers(ctx: MutationCtx) {
  return { ...triggers.wrapDB(ctx), rawDb: ctx.db };
}

/** Internal mutations that write messages must use this, so triggers run. `authenticatedMutation` wraps itself. */
export const internalMutation = customMutation(rawInternalMutation, customCtx(withTriggers));
