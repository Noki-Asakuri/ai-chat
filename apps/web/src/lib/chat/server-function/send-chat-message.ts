import { api } from "@ai-chat/backend/convex/_generated/api";
import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";

import { convexQuery } from "@convex-dev/react-query";
import { useConvex } from "convex/react";
import { toast } from "@/components/ui/toast";

import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useShallow } from "zustand/shallow";

import {
  useConfigStore,
  useConfigStoreApi,
  useConfigStoreState,
} from "@/components/provider/config-provider";

import { parseComposerInput, resolveComposerAttachments } from "@/lib/chat/composer-tokens";
import { holdSendingUploads } from "@/lib/chat/sending-uploads";
import { tryGetModelData } from "@/lib/chat/models";
import { emitStreamFeedback } from "@/lib/chat/stream-feedback";
import { setStickyToBottom } from "@/lib/chat/scroll-stickiness";
import {
  draftDelivered,
  keepUnsentDraft,
  offerDraftBack,
  restoreIntoComposer,
  type UnsentDraft,
  useComposerUnsentDrafts,
} from "@/lib/chat/unsent-drafts";
import { chatStoreActions, useChatStore } from "@/lib/store/chat-store";
import { messageStoreActions, useMessageStore } from "@/lib/store/messages-store";
import { resolveMessageProfile } from "@/lib/profiles/chat-profile";
import { profileLibraryQuery } from "@/lib/profiles/profile-library";
import { threadStoreActions, useThreadStore } from "@/lib/store/thread-store";
import type { ChatRequestBody } from "@/lib/types";
import { fromUUID, toUUID, tryCatch } from "@/lib/utils";

import {
  buildUserMessageParts,
  convertToUIChatMessages,
  linkSentUploads,
  processStreamResponse,
  type SentAttachment,
  uploadUserAttachment,
} from "../shared";
import {
  getClientErrorMessage,
  getDeprecatedModelError,
  isAbortError,
  throwIfChatResponseError,
} from "./chat-errors";
import { endUnsentTurn } from "./end-unsent-turn";
import { useSyncThreadModelConfig } from "./sync-thread-model-config";

// Chats with a send that is still starting: waiting for its profile, or creating its thread and
// messages. Until its pending reply exists nothing else stops a second send in the same chat.
const startingSends = new Set<string>();

type SentFrom = {
  chatKey: string;
  path: string | undefined;
  groupId: Id<"groups"> | null;
};

function getSentFrom(chatKey: string): SentFrom {
  return {
    chatKey,
    path: globalThis.location?.pathname,
    groupId: useThreadStore.getState().activeGroupId,
  };
}

/** The user is still in the chat a send started from: same page, and for a new chat the same session and group. */
function isStillIn(sentFrom: SentFrom): boolean {
  if (globalThis.location?.pathname !== sentFrom.path) return false;
  if (!sentFrom.chatKey.startsWith("new-chat-")) return true;
  const { newChatKey, activeGroupId } = useThreadStore.getState();
  return sentFrom.chatKey === `new-chat-${newChatKey}` && sentFrom.groupId === activeGroupId;
}

/**
 * Gives back a draft whose send couldn't start. In the same chat it goes straight back into the
 * composer. After moving to another chat it's offered from a toast instead, so it can't slip into
 * a message meant for that chat.
 */
function putBackDraft(sentFrom: SentFrom, draft: UnsentDraft, draftId: string) {
  if (!isStillIn(sentFrom)) {
    offerDraftBack(draft, draftId, "Couldn't load your profiles.");
    return;
  }
  draftDelivered(draftId);
  restoreIntoComposer(draft);
  toast.error("Couldn't load your profiles", { description: "Your message wasn't sent. Try again." });
}

type CreateMessage = (typeof api.functions.messages.addMessagesToThread)["_args"]["messages"][number];

export function useSendChatMessage() {
  const navigate = useNavigate();
  const configStore = useConfigStoreState();
  const configStoreApi = useConfigStoreApi();
  const queryClient = useQueryClient();
  const params = useParams({ from: "/_chat/threads/$threadId", shouldThrow: false });

  useComposerUnsentDrafts(configStoreApi);

  const convexClient = useConvex();
  const { syncThreadModelConfig } = useSyncThreadModelConfig();
  const { modelParams, model, notificationSound, desktopNotification } = useConfigStore(
    useShallow((state) => ({
      model: state.model,
      modelParams: state.modelParams,
      notificationSound: state.notificationSound,
      desktopNotification: state.desktopNotification,
    })),
  );

  async function sendChatRequest() {
    let threadId: Id<"threads"> | null = fromUUID<Id<"threads">>(params?.threadId) ?? null;

    const { input: composerInput, attachments } = useChatStore.getState();
    const {
      text: input,
      displayText,
      profileId,
      profileLabel,
      attachmentIds: pastAttachmentIds,
    } = parseComposerInput(composerInput);
    const messageState = useMessageStore.getState();

    const messagesHistory = messageState.messageIds
      .map((id) => messageState.messagesById[id]!)
      .toSorted((a, b) => a.createdAt - b.createdAt);

    const lastMessage = messagesHistory[messagesHistory.length - 1];

    if (lastMessage?.status === "pending" || lastMessage?.status === "streaming") return;
    // Each new chat (a fresh one after every "New chat") has its own key, as does each thread.
    const chatKey = threadId ?? `new-chat-${useThreadStore.getState().newChatKey}`;
    if (startingSends.has(chatKey)) return;

    // Naming a profile is a hand pick even when it's the one already shown, so a later default
    // can't replace it, and a thread saves it (the server skips a write that changes nothing).
    if (profileId) {
      configStore.chooseProfile(profileId);
      if (threadId) {
        void syncThreadModelConfig({ threadId, modelParams: { profile: profileId } });
      } else {
        // A new chat keeps the pick with its unsent draft, as the picker does.
        threadStoreActions.rememberNewChatProfile(profileId);
      }
    }

    // A message can be just attachments, with no text.
    const hasAttachments = attachments.length > 0 || pastAttachmentIds.length > 0;

    if (!input && !hasAttachments) {
      if (!profileId) return;

      chatStoreActions.setInput("");
      toast.success(`Using ${profileLabel ?? "profile"} for this thread`);
      return;
    }

    // The draft is taken as it is now and cleared at once: the composer is shared by every chat, so
    // nothing typed later (maybe in another chat, for another model) can be swept into this send.
    const sentFrom = getSentFrom(chatKey);
    chatStoreActions.resetInput();
    // Its text is kept until the message is in its thread, so a reload meanwhile can't lose it.
    const draftId = keepUnsentDraft(composerInput);

    // Everything up to the pending reply, which then blocks another send in this chat by itself.
    let createdThreadId: Id<"threads"> | null = null;
    async function startSend() {
      // The group is read once, here, so a new thread and its profile can't come from different
      // groups if the sidebar switches while the steps below wait. A thread uses its own group.
      const newChatGroupId = useThreadStore.getState().activeGroupId;
      const [profile, profileError] = await tryCatch(
        (async () => {
          const threadMeta = threadId
            ? await queryClient.query(convexQuery(api.functions.threads.getThreadPageMeta, { threadId }))
            : undefined;
          return resolveMessageProfile({
            messageProfileId: profileId,
            currentProfileId: modelParams.profile,
            chosen: configStoreApi.getState().profileChosen,
            // A thread that never saved a profile still follows its group's default.
            savedProfileId: threadMeta?.latestModelParams.profile,
            groupId: threadMeta ? threadMeta.groupId : newChatGroupId,
            loadLibrary: () => queryClient.query(profileLibraryQuery),
          });
        })(),
      );
      if (profileError) {
        // Sending now could save this chat with no profile, even though its group has one.
        console.error("[Chat] Failed to load the chat's profile before sending", profileError);
        putBackDraft(sentFrom, { input: composerInput, attachments }, draftId);
        return null;
      }

      if (!threadId) threadStoreActions.forgetNewChatProfile();

      const requestModelParams = { ...modelParams, profile };
      const acceptedInputs = tryGetModelData(model)?.modalities.input ?? [];
      const [pastAttachments, pastAttachmentsError] = await tryCatch(
        resolveComposerAttachments(convexClient, pastAttachmentIds),
      );
      if (pastAttachmentsError) {
        console.error("[Chat] Failed to resolve referenced attachments", pastAttachmentsError);
        toast.error("Couldn't attach referenced files", { description: pastAttachmentsError.message });
      }
      const referencedAttachments: SentAttachment[] = (pastAttachments ?? [])
        .filter((attachment) => acceptedInputs.includes(attachment.type))
        .map(({ _id, name, size, mimeType, path }) => ({ attachmentId: _id, name, size, mimeType, path }));

      if (!threadId) {
        threadId = await convexClient.mutation(api.functions.threads.createThread, {
          groupId: newChatGroupId,
          latestModel: model,
          latestModelParams: requestModelParams,
        });

        createdThreadId = threadId;
        startingSends.add(threadId);
        // Opened only if the user is still on that new chat; otherwise it waits in the sidebar.
        if (isStillIn(sentFrom)) {
          await navigate({ to: "/threads/$threadId", params: { threadId: toUUID(threadId) } });
        }
      }

      const abortController = new AbortController();

      // Past files are saved with the message now. Added files keep their chips, previewed from the
      // local files, until they're uploaded and saved with it below.
      const uploadingIds = new Set(attachments.map((attachment) => attachment.id));
      const userMessage: CreateMessage = {
        messageId: crypto.randomUUID(),
        role: "user",
        status: "complete",
        parts: buildUserMessageParts(displayText, referencedAttachments, uploadingIds).displayParts,
        attachments: referencedAttachments.map((attachment) => attachment.attachmentId),
      };

      const assistantMetadata = {
        model: { request: model, response: null },
        finishReason: null,
        timeToFirstTokenMs: 0,
        usages: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
        durations: { request: 0, reasoning: 0, text: 0 },
        modelParams: requestModelParams,
      } satisfies CreateMessage["metadata"];
      const assistantMessage: CreateMessage = {
        messageId: crypto.randomUUID(),
        role: "assistant",
        status: "pending",
        parts: [],
        attachments: [],
        metadata: assistantMetadata,
      };

      const heldUploads = holdSendingUploads(userMessage.messageId, attachments);
      let assistantMessageId: Id<"messages">;
      try {
        assistantMessageId = await convexClient.mutation(api.functions.messages.addMessagesToThread, {
          threadId,
          messages: [userMessage, assistantMessage],
        });
      } catch (error) {
        heldUploads.release();
        throw error;
      }

      // Sending a new message is explicit intent to follow the latest response.
      if ("window" in globalThis) {
        setStickyToBottom(true);
        window.dispatchEvent(new Event("chat:force-scroll-bottom"));
      }

      messageStoreActions.setController(threadId, {
        controller: abortController,
        assistantMessageId,
      });

      return {
        threadId,
        abortController,
        assistantMessageId,
        assistantMetadata,
        userMessage,
        requestModelParams,
        referencedAttachments,
        heldUploads,
      };
    }

    startingSends.add(chatKey);
    const [started, startError] = await tryCatch(startSend());
    startingSends.delete(chatKey);
    if (createdThreadId) startingSends.delete(createdThreadId);
    if (startError || started) draftDelivered(draftId);
    if (startError) throw startError;
    if (!started) return;

    const {
      abortController,
      assistantMessageId,
      assistantMetadata,
      userMessage,
      requestModelParams,
      referencedAttachments,
      heldUploads,
    } = started;
    threadId = started.threadId;

    const sentThreadId = started.threadId;
    const [requestParts, uploadError] = await tryCatch(
      linkSentUploads({
        displayText,
        referencedAttachments,
        uploads: attachments,
        upload: (uploads) =>
          uploadUserAttachment(uploads, sentThreadId, {
            onProgress: heldUploads.setProgress,
            signal: abortController.signal,
          }),
        save: async ({ parts, attachmentIds }) => {
          await convexClient.mutation(api.functions.messages.addAttachmentsToMessage, {
            messageId: userMessage.messageId,
            parts,
            attachmentIds,
          });
        },
        discard: async (attachmentIds) => {
          await convexClient.mutation(api.functions.attachments.deleteAttachments, { attachmentIds });
        },
        hold: heldUploads,
      }),
    );

    const turnEnded = await endUnsentTurn({
      convexClient,
      threadId: sentThreadId,
      assistantMessageId,
      metadata: assistantMetadata,
      abortController,
      error: uploadError,
      feedback: { soundEnabled: notificationSound, desktopEnabled: desktopNotification },
    });
    if (turnEnded || !requestParts) return;

    const messages = convertToUIChatMessages(messagesHistory);
    messages.push({ role: "user", id: userMessage.messageId, parts: requestParts });

    try {
      const body: ChatRequestBody = {
        model,
        threadId,
        messages,
        assistantMessageId,
        modelParams: requestModelParams,
      };

      const response = await fetch(new URL("/api/ai/chat", import.meta.env.VITE_API_ENDPOINT), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: abortController.signal,
      });

      await throwIfChatResponseError(response);

      const responseStreamId = response.headers.get("X-Stream-Id");
      if (responseStreamId) {
        messageStoreActions.setController(threadId, {
          controller: abortController,
          assistantMessageId,
          streamId: responseStreamId,
        });
      }

      await processStreamResponse(response, assistantMessageId, threadId, abortController);
      emitStreamFeedback({
        status: "success",
        threadId,
        soundEnabled: notificationSound,
        desktopEnabled: desktopNotification,
      });
    } catch (error) {
      messageStoreActions.removeController(threadId, abortController);
      if (isAbortError(error)) return;

      const errorMessage = getClientErrorMessage(error);
      const deprecatedModelError = getDeprecatedModelError(error);

      emitStreamFeedback({
        status: "error",
        threadId,
        soundEnabled: notificationSound,
        desktopEnabled: desktopNotification,
        errorMessage,
      });

      if (assistantMessageId) {
        const [, updateError] = await tryCatch(
          convexClient.mutation(api.functions.messages.updateErrorMessage, {
            messageId: assistantMessageId,
            error: errorMessage,
            metadata: {
              model: { request: model, response: null },
              modelParams: requestModelParams,
            },
          }),
        );

        if (updateError) {
          console.error("[Chat] Failed to persist request error", updateError);
        }
      }

      if (deprecatedModelError) {
        toast.error("Selected model is deprecated", {
          description: deprecatedModelError.message,
          actionProps: {
            children: `Switch to ${deprecatedModelError.replacementModelName}`,
            onClick: () => {
              chatStoreActions.retainCompatibleAttachments(deprecatedModelError.replacementModelId);
              configStore.setConfig({
                model: deprecatedModelError.replacementModelId,
                defaultModel: deprecatedModelError.replacementModelId,
              });
            },
          },
        });
        return;
      }

      toast.error("Failed to send message", { description: errorMessage });
      return;
    }

    messageStoreActions.removeController(threadId, abortController);
  }

  return { sendChatRequest };
}
