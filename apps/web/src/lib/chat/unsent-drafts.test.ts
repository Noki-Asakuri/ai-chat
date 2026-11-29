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

const { draftDelivered, forgetUnsentDrafts, keepUnsentDraft, offerDraftBack, useComposerUnsentDrafts } =
  await import("./unsent-drafts");
const { chatStoreActions, useChatStore } = await import("@/lib/store/chat-store");
const { renderHook } = await import("@testing-library/react");

const image: UserAttachment = { id: "u1", file: new File(["x"], "a.png"), type: "image" };
const anyModel = { getState: () => ({ model: "any" }) };
const saved = () => JSON.parse(sessionStorage.getItem("unsent-drafts") ?? "[]");
// The composer offers saved drafts once the page's effects have run.
const afterEffects = () => new Promise((resolve) => setTimeout(resolve, 0));
// A reload: this tab's storage is kept, everything held in memory is gone.
let reloads = 0;
const reload = async (): Promise<typeof import("./unsent-drafts")> => import(`./unsent-drafts.ts?reload=${++reloads}`);

afterEach(() => {
  shown.length = 0;
  closed.length = 0;
  forgetUnsentDrafts();
  chatStoreActions.resetInput();
});

describe("unsent drafts", () => {
  test("the toast puts the draft back once and closes", () => {
    offerDraftBack({ input: "hello", attachments: [] }, "d1");
    const action = shown[0]?.actionProps?.onClick;

    action?.();
    action?.();

    expect(useChatStore.getState().input).toBe("hello");
    expect(closed).toEqual(["d1"]);
    expect(saved()).toEqual([]);
  });

  test("a draft is kept from Enter, so a reload before it's sent offers it back", async () => {
    const id = keepUnsentDraft("keep me");
    expect(saved()).toEqual([{ id, input: "keep me" }]);

    // Still sending on this page: opening another chat doesn't offer it.
    renderHook(() => useComposerUnsentDrafts(anyModel));
    await afterEffects();
    expect(shown).toEqual([]);

    const reloaded = await reload();
    renderHook(() => reloaded.useComposerUnsentDrafts(anyModel));
    await afterEffects();

    expect(shown.map((options) => options.id)).toEqual([id]);
    shown[0]?.actionProps?.onClick?.();
    expect(useChatStore.getState().input).toBe("keep me");
  });

  test("once the message is in its thread, its saved copy goes", () => {
    const id = keepUnsentDraft("sent");
    draftDelivered(id);
    expect(saved()).toEqual([]);
  });

  test("signing out drops every saved draft", () => {
    keepUnsentDraft("private");
    offerDraftBack({ input: "also private", attachments: [] }, "d2");

    forgetUnsentDrafts();

    expect(saved()).toEqual([]);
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
