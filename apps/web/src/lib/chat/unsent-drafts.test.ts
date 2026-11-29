import { afterEach, describe, expect, mock, test } from "bun:test";
import type { UserAttachment } from "../types";

await import("@/test/dom");

type ToastOptions = {
  id: string;
  onClose?: () => void;
  actionProps?: { onClick?: () => void };
};
const shown: ToastOptions[] = [];
const closed: string[] = [];
await mock.module("@/components/ui/toast", () => ({
  toast: {
    error: (_title: string, options: ToastOptions) => {
      shown.push(options);
      return options.id;
    },
    close: (id: string) => {
      closed.push(id);
      shown.find((options) => options.id === id)?.onClose?.();
    },
  },
}));

const { offerDraftBack, useComposerUnsentDrafts } = await import("./unsent-drafts");
const { chatStoreActions, useChatStore } = await import("@/lib/store/chat-store");
const { renderHook } = await import("@testing-library/react");

const image: UserAttachment = { id: "u1", file: new File(["x"], "a.png"), type: "image" };

afterEach(() => {
  shown.length = 0;
  closed.length = 0;
  localStorage.removeItem("unsent-drafts");
  chatStoreActions.resetInput();
});

describe("offerDraftBack", () => {
  test("puts the draft back once and closes its toast", () => {
    offerDraftBack({ input: "hello", attachments: [] }, "d1");
    const action = shown[0]?.actionProps?.onClick;

    action?.();
    action?.();

    expect(useChatStore.getState().input).toBe("hello");
    expect(closed).toEqual(["d1"]);
    expect(localStorage.getItem("unsent-drafts")).toBeNull();
  });

  test("keeps the text through a reload and offers it again when a composer opens", () => {
    offerDraftBack({ input: "keep me", attachments: [] }, "d2");
    expect(JSON.parse(localStorage.getItem("unsent-drafts") ?? "[]")).toEqual([{ id: "d2", input: "keep me" }]);

    // A reload: the toast and its in-memory copy are gone, the saved text isn't.
    shown[0]?.onClose?.();
    localStorage.setItem("unsent-drafts", JSON.stringify([{ id: "d2", input: "keep me" }]));
    shown.length = 0;

    const settings = { getState: () => ({ model: "any" }) };
    renderHook(() => useComposerUnsentDrafts(settings));

    expect(shown.map((options) => options.id)).toEqual(["d2"]);
    shown[0]?.actionProps?.onClick?.();
    expect(useChatStore.getState().input).toBe("keep me");
  });

  test("put back off a chat, files are checked against the model once a chat opens", () => {
    offerDraftBack({ input: "see this", attachments: [image] }, "d3");
    shown[0]?.actionProps?.onClick?.();
    expect(useChatStore.getState().attachments).toEqual([image]);

    const textOnly = { getState: () => ({ model: "no-such-model" }) };
    renderHook(() => useComposerUnsentDrafts(textOnly));

    expect(useChatStore.getState().attachments).toEqual([]);
  });
});
