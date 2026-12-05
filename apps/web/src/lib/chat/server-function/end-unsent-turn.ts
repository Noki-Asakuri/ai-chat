import { api } from "@ai-chat/backend/convex/_generated/api";
import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";
import type { ConvexReactClient } from "convex/react";

import { toast } from "@/components/ui/toast";

import { emitStreamFeedback } from "@/lib/chat/stream-feedback";
import { messageStoreActions } from "@/lib/store/messages-store";
import { tryCatch } from "@/lib/utils";

import { getUploadFailureMessage } from "../shared";

type ReplyMetadata = NonNullable<
  (typeof api.functions.messages.updateFinishedMessageById)["_args"]["updates"]["metadata"]
>;

type EndUnsentTurnOptions = {
  convexClient: Pick<ConvexReactClient, "mutation">;
  threadId: Id<"threads">;
  /** The pending reply to the message. */
  assistantMessageId: Id<"messages">;
  /** The pending reply's metadata, which it's saved with if it's stopped. */
  metadata: ReplyMetadata;
  /** The send's controller, which Stop aborts. */
  abortController: AbortController;
  /** Why the message's files weren't sent, or null if they were. */
  error: Error | null;
  feedback: { soundEnabled: boolean; desktopEnabled: boolean };
};

/**
 * Ends a send's turn before its request when the message can't go: stopped while its files were
 * uploading, or its files failed to. Stopped, the reply ends as stopped, as one stopped while
 * streaming does, with no toast. Failed, it ends with an error naming the files, and a toast says
 * so. Returns whether the turn was ended.
 */
export async function endUnsentTurn({
  convexClient,
  threadId,
  assistantMessageId,
  metadata,
  abortController,
  error,
  feedback,
}: EndUnsentTurnOptions): Promise<boolean> {
  if (abortController.signal.aborted) {
    messageStoreActions.removeController(threadId, abortController);
    messageStoreActions.markMessageAborted(threadId, assistantMessageId);
    const [, saveError] = await tryCatch(
      convexClient.mutation(api.functions.messages.updateFinishedMessageById, {
        messageId: assistantMessageId,
        updates: { metadata: { ...metadata, finishReason: "aborted" } },
      }),
    );
    if (saveError) console.error("[Chat] Failed to save a reply stopped before its request", saveError);
    return true;
  }

  if (!error) return false;

  messageStoreActions.removeController(threadId, abortController);
  console.error("[Chat] Failed to upload a message's files", error);
  const errorMessage = getUploadFailureMessage(error, "text");

  emitStreamFeedback({
    status: "error",
    threadId,
    soundEnabled: feedback.soundEnabled,
    desktopEnabled: feedback.desktopEnabled,
    errorMessage,
  });

  const [, saveError] = await tryCatch(
    convexClient.mutation(api.functions.messages.updateErrorMessage, {
      messageId: assistantMessageId,
      error: getUploadFailureMessage(error, "markdown"),
      metadata: { model: metadata.model, modelParams: metadata.modelParams },
    }),
  );
  if (saveError) console.error("[Chat] Failed to persist upload error", saveError);

  toast.error("Failed to send message", { description: errorMessage });
  return true;
}
