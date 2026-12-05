import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";
import { afterAll, afterEach, describe, expect, mock, setDefaultTimeout, test } from "bun:test";

import type { RetryTurnOptions, RetryTurnResult } from "@/lib/chat/server-function/retry-turn";
import type { UserAttachment } from "@/lib/types";
import { testId, testMessage } from "@/test/fixtures";

setDefaultTimeout(20_000);

await import("@/test/dom");
const { act, renderHook, waitFor } = await import("@testing-library/react");

type Uploaded = {
  uploadId: string;
  attachmentId: Id<"attachments">;
  name: string;
  size: number;
  mimeType: string;
  path: string;
};
type UploadOptions = { onProgress?: (uploadId: string, progress: number) => void };

const deletedIds: unknown[] = [];
const toasts: Array<{ title: string; description?: string }> = [];
const retries: RetryTurnOptions[] = [];
let retryResult: RetryTurnResult = { status: "started" };
let upload: (attachments: UserAttachment[], options: UploadOptions) => Promise<Uploaded[]> = async () => [];

const realConvexReact = await import("convex/react");
await mock.module("convex/react", () => ({
  ...realConvexReact,
  useConvex: () => ({ query: async () => [] }),
  useMutation:
    () =>
    async ({ attachmentIds }: { attachmentIds: unknown[] }) => {
      deletedIds.push(...attachmentIds);
    },
}));
const realSessions = await import("convex-helpers/react/sessions");
await mock.module("convex-helpers/react/sessions", () => ({ ...realSessions, useSessionId: () => ["s1"] }));
await mock.module("@/lib/chat/server-function/retry-turn", () => ({
  useRetryTurn: () => ({
    retryTurn: async (options: RetryTurnOptions) => {
      retries.push(options);
      if (retryResult.status === "started" || ("phase" in retryResult && retryResult.phase === "stream")) {
        options.onPrepared?.();
      }
      return retryResult;
    },
  }),
}));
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
const realShared = await import("@/lib/chat/shared");
await mock.module("@/lib/chat/shared", () => ({
  ...realShared,
  uploadUserAttachment: (
    attachments: UserAttachment[],
    _threadId: Id<"threads">,
    options: UploadOptions = {},
  ) => upload(attachments, options),
}));

const { getEditUploadErrorDescription, useChatEditSave } = await import("./use-chat-edit-save");
const { AttachmentUploadError } = await import("@/lib/chat/shared");
const { getSendingUpload, holdSendingUploads } = await import("@/lib/chat/sending-uploads");
const { chatStoreActions, useChatStore } = await import("@/lib/store/chat-store");
const { messageStoreActions } = await import("@/lib/store/messages-store");

afterAll(() => mock.restore());

const threadId = testId<"threads">("t1");
const messageId = testId<"messages">("doc_m1");
const pdf = (fileId: string): UserAttachment => ({
  id: fileId,
  file: new File(["%PDF"], `${fileId}.pdf`, { type: "application/pdf" }),
  type: "pdf",
});
const uploadedAs = (file: UserAttachment): Uploaded => ({
  uploadId: file.id,
  attachmentId: testId<"attachments">(`att_${file.id}`),
  name: file.file.name,
  size: file.file.size,
  mimeType: "application/pdf",
  path: `u/t/${file.id}.pdf`,
});

function startEditing(attachments: UserAttachment[]) {
  messageStoreActions.syncMessages(threadId, {
    messages: [
      testMessage({ _id: messageId, threadId, messageId: "client-m1", role: "user", status: "complete" }),
    ],
  });
  messageStoreActions.setCurrentThreadId(threadId);
  chatStoreActions.setEditMessage({
    _id: messageId,
    input: `Look at ${attachments.map((file) => `[@${file.file.name}](upload:${file.id})`).join(" ")}`,
    model: "test-model",
    currentAttachments: [],
    keptAttachmentIds: [],
    attachments,
    modelParams: {},
  });
}

/**
 * The editor keeps the files, under new tray ids and with their chips pointing at them: the old ids
 * name uploads that were deleted, and that deletion finishes later, so a retry mustn't reuse them.
 */
function expectRenewedIds(files: UserAttachment[]) {
  const edit = useChatStore.getState().editMessage;
  expect(edit?.attachments.map((attachment) => attachment.file)).toEqual(files.map((file) => file.file));
  for (const [index, attachment] of (edit?.attachments ?? []).entries()) {
    const old = files[index]!;
    expect(attachment.id).not.toBe(old.id);
    expect(edit?.input).toContain(`[@${old.file.name}](upload:${attachment.id})`);
    expect(edit?.input).not.toContain(`upload:${old.id})`);
  }
}

afterEach(() => {
  chatStoreActions.setEditMessage(null);
  deletedIds.length = 0;
  toasts.length = 0;
  retries.length = 0;
  retryResult = { status: "started" };
  upload = async () => [];
});

describe("useChatEditSave", () => {
  test("holds the edit's files under the message, with progress, and marks them sent once it's saved", async () => {
    const file = pdf("e1");
    const earlier = holdSendingUploads("client-m1", [pdf("old")]);
    earlier.markFailed();

    let finishUpload: (() => void) | undefined;
    upload = (_attachments, { onProgress }) =>
      new Promise((resolve) => {
        onProgress?.("e1", 0.5);
        finishUpload = () => resolve([uploadedAs(file)]);
      });
    startEditing([file]);

    const { result } = renderHook(() => useChatEditSave());
    act(() => result.current.saveEdits());

    await waitFor(() => expect(getSendingUpload("e1")?.progress).toBe(0.5));
    expect(getSendingUpload("e1")).toMatchObject({ messageId: "client-m1", status: "uploading" });

    await act(async () => finishUpload?.());
    await waitFor(() => expect(useChatStore.getState().editMessage).toBeNull());

    expect(retries[0]?.userMessage?.attachments).toEqual([testId<"attachments">("att_e1")]);
    expect(getSendingUpload("e1")?.status).toBe("sent");
    // The message's earlier failed file no longer belongs to it.
    expect(getSendingUpload("old")).toBeUndefined();
    expect(deletedIds).toEqual([]);
  });

  test("a failed upload keeps the editor open, says which file failed and lets go of the files", async () => {
    const files = [pdf("e2"), pdf("e3")];
    upload = () => Promise.reject(new AttachmentUploadError([files[1]!]));
    startEditing(files);

    const { result } = renderHook(() => useChatEditSave());
    act(() => result.current.saveEdits());

    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0]).toEqual({
      title: "Your edit wasn't saved",
      description: "Couldn't upload e3.pdf. Try again, or remove it.",
    });
    expect(retries).toEqual([]);
    expect(getSendingUpload("e2")).toBeUndefined();
    expectRenewedIds(files);
    expect(getSendingUpload("e3")).toBeUndefined();
  });

  test("an edit that can't be prepared deletes the files it uploaded and lets go of them", async () => {
    const file = pdf("e4");
    upload = async () => [uploadedAs(file)];
    retryResult = { status: "failed", phase: "preparation" };
    startEditing([file]);

    const { result } = renderHook(() => useChatEditSave());
    act(() => result.current.saveEdits());

    await waitFor(() => expect(deletedIds).toEqual(["att_e4"]));
    expect(getSendingUpload("e4")).toBeUndefined();
    expectRenewedIds([file]);
  });
});

describe("renewEditAttachmentIds", () => {
  test("leaves alone the edit of another message, opened while the save was failing", () => {
    const file = pdf("e5");
    startEditing([file]);

    chatStoreActions.renewEditAttachmentIds(testId<"messages">("doc_other"));
    expect(useChatStore.getState().editMessage?.attachments).toEqual([file]);
  });
});

describe("getEditUploadErrorDescription", () => {
  test("names the files that failed and what to do", () => {
    expect(getEditUploadErrorDescription(new AttachmentUploadError([pdf("a"), pdf("b")]))).toBe(
      "Couldn't upload a.pdf and b.pdf. Try again, or remove them.",
    );
    expect(getEditUploadErrorDescription(new Error("Network down"))).toBe("Network down");
  });
});
