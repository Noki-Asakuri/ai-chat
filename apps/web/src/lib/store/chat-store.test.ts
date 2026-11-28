import { afterEach, describe, expect, test } from "bun:test";
import type { UserAttachment } from "../types";

await import("@/test/dom");

afterEach(() => localStorage.removeItem("local-chat-store"));

describe("chat store draft", () => {
  test("a saved draft is restored when the store first loads, with added files' chips as names", async () => {
    // As on a page load: the draft is in storage before the store module runs. The query loads a
    // fresh copy of the module, even when another test file has already loaded it.
    localStorage.setItem(
      "local-chat-store",
      JSON.stringify({ state: { input: "my long draft [@a.pdf](upload:u1)" }, version: 0 }),
    );
    const { useChatStore } = await import(`./chat-store.ts?fresh-load=${Date.now()}`);

    expect(useChatStore.persist.hasHydrated()).toBe(true);
    expect(useChatStore.getState().input).toBe("my long draft [@a.pdf](name:)");
  });
});

describe("restoreDraft", () => {
  const file: UserAttachment = { id: "u1", file: new File(["x"], "a.pdf"), type: "pdf" };

  test("puts an unsent draft back into an empty composer", async () => {
    const { chatStoreActions, useChatStore } = await import("./chat-store");
    chatStoreActions.resetInput();

    chatStoreActions.restoreDraft({ input: "hello", attachments: [file] });

    expect(useChatStore.getState().input).toBe("hello");
    expect(useChatStore.getState().attachments).toEqual([file]);
    chatStoreActions.resetInput();
  });

  test("keeps both the unsent draft and one typed while the send waited", async () => {
    const { chatStoreActions, useChatStore } = await import("./chat-store");
    const newer: UserAttachment = { id: "u2", file: new File(["y"], "b.png"), type: "image" };
    useChatStore.setState({ input: "newer", attachments: [newer] });

    chatStoreActions.restoreDraft({ input: "hello", attachments: [file] });

    expect(useChatStore.getState().input).toBe("hello\n\nnewer");
    expect(useChatStore.getState().attachments.map((a) => a.id)).toEqual(["u1", "u2"]);
    chatStoreActions.resetInput();
  });
});
