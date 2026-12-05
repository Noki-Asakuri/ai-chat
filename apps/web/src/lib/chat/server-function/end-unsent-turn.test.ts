import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import type { ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";

import { testId, testMessage } from "@/test/fixtures";
import type { UserAttachment } from "@/lib/types";

const toasts: Array<{ title: string; description?: string }> = [];
const feedback: Array<{ status: string; errorMessage?: string }> = [];

const realToast = await import("@/components/ui/toast");
await mock.module("@/components/ui/toast", () => ({
  ...realToast,
  toast: {
    ...realToast.toast,
    error: (title: string, options?: { description?: string }) => {
      toasts.push({ title, description: options?.description });
    },
  },
}));
await mock.module("@/lib/chat/stream-feedback", () => ({
  emitStreamFeedback: (options: { status: string; errorMessage?: string }) => {
    feedback.push({ status: options.status, errorMessage: options.errorMessage });
  },
}));

const { endUnsentTurn } = await import("./end-unsent-turn");
const { AttachmentUploadError } = await import("../shared");
const { messageStoreActions, useMessageStore } = await import("@/lib/store/messages-store");

afterAll(() => mock.restore());

const threadId = testId<"threads">("t1");
const assistantMessageId = testId<"messages">("a1");
const metadata = {
  model: { request: "test-model", response: null },
  finishReason: null,
  timeToFirstTokenMs: 0,
  usages: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
  durations: { request: 0, reasoning: 0, text: 0 },
  modelParams: { effort: "medium" as const, webSearch: false },
};

type MutationArgs = Parameters<ConvexReactClient["mutation"]>[1];

function setUp() {
  const mutations: Array<{ name: string; args: MutationArgs }> = [];
  const convexClient: Pick<ConvexReactClient, "mutation"> = {
    mutation: async (reference, args) => {
      mutations.push({ name: getFunctionName(reference), args });
      return null;
    },
  };

  messageStoreActions.syncMessages(threadId, {
    messages: [
      testMessage({
        _id: assistantMessageId,
        threadId,
        messageId: "reply1",
        role: "assistant",
        status: "pending",
        metadata,
      }),
    ],
  });

  const abortController = new AbortController();
  messageStoreActions.setController(threadId, { controller: abortController, assistantMessageId });

  const options = {
    convexClient,
    threadId,
    assistantMessageId,
    metadata,
    abortController,
    feedback: { soundEnabled: false, desktopEnabled: false },
  };
  const reply = () => useMessageStore.getState().threadsById[threadId]?.messagesById[assistantMessageId];
  return { mutations, options, abortController, reply };
}

const file = (name: string): UserAttachment => ({ id: name, file: new File(["x"], name), type: "pdf" });

afterEach(() => {
  toasts.length = 0;
  feedback.length = 0;
});

describe("endUnsentTurn", () => {
  test("goes on to the request when the files were sent", async () => {
    const { mutations, options } = setUp();

    expect(await endUnsentTurn({ ...options, error: null })).toBe(false);
    expect(mutations).toEqual([]);
    expect(useMessageStore.getState().controllers[threadId]).toBeDefined();
  });

  test("a failed upload ends the reply with an error naming the file, and says so", async () => {
    const { mutations, options } = setUp();
    const error = new AttachmentUploadError([file("notes_v2.pdf")]);

    expect(await endUnsentTurn({ ...options, error })).toBe(true);

    expect(useMessageStore.getState().controllers[threadId]).toBeUndefined();
    expect(mutations).toEqual([
      {
        name: "functions/messages:updateErrorMessage",
        args: {
          messageId: assistantMessageId,
          error:
            "Couldn't upload notes&#95;v2&#46;pdf, so this message wasn't sent. Edit it to add the file again.",
          metadata: { model: metadata.model, modelParams: metadata.modelParams },
        },
      },
    ]);
    const shown = "Couldn't upload notes_v2.pdf, so this message wasn't sent. Edit it to add the file again.";
    expect(toasts).toEqual([{ title: "Failed to send message", description: shown }]);
    expect(feedback).toEqual([{ status: "error", errorMessage: shown }]);
  });

  test("stopping while the files upload ends the reply as stopped, with no error or toast", async () => {
    const { mutations, options, abortController, reply } = setUp();
    abortController.abort("User aborted");

    const error = new DOMException("The upload was cancelled.", "AbortError");
    expect(await endUnsentTurn({ ...options, error })).toBe(true);

    expect(useMessageStore.getState().controllers[threadId]).toBeUndefined();
    expect(reply()).toMatchObject({ status: "complete", metadata: { finishReason: "aborted" } });
    expect(mutations).toEqual([
      {
        name: "functions/messages:updateFinishedMessageById",
        args: {
          messageId: assistantMessageId,
          updates: { metadata: { ...metadata, finishReason: "aborted" } },
        },
      },
    ]);
    expect(toasts).toEqual([]);
    expect(feedback).toEqual([]);
  });
});
