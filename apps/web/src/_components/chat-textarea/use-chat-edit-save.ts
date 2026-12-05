import { api } from "@ai-chat/backend/convex/_generated/api";

import { useSessionId } from "convex-helpers/react/sessions";
import { useConvex, useMutation } from "convex/react";
import * as React from "react";
import { toast } from "@/components/ui/toast";

import { parseComposerInput, resolveComposerAttachments } from "@/lib/chat/composer-tokens";
import { tryGetModelData } from "@/lib/chat/models";
import { useRetryTurn } from "@/lib/chat/server-function/retry-turn";
import { getEditSentAttachments } from "@/lib/chat/edit-attachments";
import { forgetSendingUploads, holdSendingUploads } from "@/lib/chat/sending-uploads";
import { AttachmentUploadError, buildUserMessageParts, uploadUserAttachment } from "@/lib/chat/shared";
import { chatStoreActions, useChatStore } from "@/lib/store/chat-store";
import { useMessageStore } from "@/lib/store/messages-store";
import { tryCatch } from "@/lib/utils";

/** Why an edit wasn't saved when its added files couldn't be uploaded, for a toast. */
export function getEditUploadErrorDescription(error: Error): string {
  if (!(error instanceof AttachmentUploadError)) return error.message;
  const subject = error.failedUploads.length === 1 ? "it" : "them";
  return `${error.message} Try again, or remove ${subject}.`;
}

export function useChatEditSave() {
  const { retryTurn } = useRetryTurn();
  const deleteAttachments = useMutation(api.functions.attachments.deleteAttachments);
  const [sessionId] = useSessionId();
  const convexClient = useConvex();
  const [isSaving, startSaving] = React.useTransition();

  function saveEdits() {
    if (isSaving) return;

    const editMessage = useChatStore.getState().editMessage;
    const threadId = useMessageStore.getState().currentThreadId;

    if (!editMessage || !sessionId || !threadId) return;
    // Read now, while the edited message's thread is the one loaded: the user may switch chats
    // before the edit is saved.
    const editedMessageId = useMessageStore.getState().messagesById[editMessage._id]?.messageId;

    const { displayText, attachmentIds: referencedIds } = parseComposerInput(editMessage.input);

    startSaving(async () => {
      const acceptedInputs = tryGetModelData(editMessage.model)?.modalities.input ?? [];
      // Chips for the message's own files need no lookup; whether they're sent depends on the tray.
      const currentIds = new Set<string>(editMessage.currentAttachments.map((attachment) => attachment._id));
      const referenced = await resolveComposerAttachments(
        convexClient,
        referencedIds.filter((id) => !currentIds.has(id)),
      );

      // The added files are held under the message, as a sent message's are: the editor's tray shows
      // their progress, and once the edit is saved, the message previews them until it shows them.
      const addedFiles = editMessage.attachments;
      const heldUploads = editedMessageId ? holdSendingUploads(editedMessageId, addedFiles) : undefined;
      const [uploaded, uploadError] = await tryCatch(
        uploadUserAttachment(addedFiles, threadId, { onProgress: heldUploads?.setProgress }),
      );
      if (uploadError) {
        // The editor stays open with the files still in its tray, so nothing is kept to show. Their
        // uploads were deleted, so trying again uploads them under new ids.
        heldUploads?.release();
        chatStoreActions.renewEditAttachmentIds(editMessage._id);
        console.error("[Chat] Failed to upload an edit's files", uploadError);
        toast.error("Your edit wasn't saved", {
          description: getEditUploadErrorDescription(uploadError),
        });
        return;
      }

      const sentAttachments = getEditSentAttachments(
        editMessage,
        referenced.filter((attachment) => acceptedInputs.includes(attachment.type)),
        uploaded,
      );
      const { displayParts, requestParts } = buildUserMessageParts(displayText, sentAttachments);

      const result = await retryTurn({
        userMessageId: editMessage._id,
        modelId: editMessage.model,
        modelParams: editMessage.modelParams,
        onPrepared: () => {
          chatStoreActions.setEditMessage(null);
          // The edit decides the message's files now, so a tile of one that failed to upload goes.
          if (editedMessageId) {
            forgetSendingUploads(
              editedMessageId,
              addedFiles.map((file) => file.id),
            );
          }
          heldUploads?.markSent();
        },

        userMessage: {
          messageId: editMessage._id,
          parts: displayParts,
          attachments: sentAttachments.map((attachment) => attachment.attachmentId),
          requestParts,
        },
      });

      if (result.status === "started" || (result.status === "failed" && result.phase === "stream")) return;

      // The edit wasn't saved, so the files it uploaded aren't the message's.
      heldUploads?.release();
      if (uploaded.length > 0) {
        chatStoreActions.renewEditAttachmentIds(editMessage._id);
        try {
          await deleteAttachments({ attachmentIds: uploaded.map((attachment) => attachment.attachmentId) });
        } catch (error) {
          console.error("[Chat] Failed to clean up attachments after retry preparation", error);
        }
      }
    });
  }

  return { isSaving, saveEdits };
}
