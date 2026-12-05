import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";
import { describe, expect, setDefaultTimeout, test } from "bun:test";

setDefaultTimeout(20_000);

await import("@/test/dom");
const { act, render, waitFor } = await import("@testing-library/react");

const { ChatEditAttachmentsDisplay } = await import("./chat-edit-attachments-display");
const { holdSendingUploads } = await import("@/lib/chat/sending-uploads");
const { chatStoreActions } = await import("@/lib/store/chat-store");

function messageId(value: string): Id<"messages"> {
  // SAFETY: The tray only shows the edit's files, so a plain string can stand in for the message id.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return value as Id<"messages">;
}

describe("ChatEditAttachmentsDisplay", () => {
  test("shows a file added in the edit uploading with its progress while the edit is saved", async () => {
    const file = {
      id: "e1",
      file: new File(["%PDF"], "notes.pdf", { type: "application/pdf" }),
      type: "pdf" as const,
    };
    chatStoreActions.setEditMessage({
      _id: messageId("m1"),
      input: "",
      model: "test-model",
      currentAttachments: [],
      keptAttachmentIds: [],
      attachments: [file],
      modelParams: {},
    });
    const { container, unmount } = render(<ChatEditAttachmentsDisplay />);
    const hold = holdSendingUploads("client-m1", [file]);
    try {
      await waitFor(() => expect(container.textContent).toContain("notes.pdf"));
      const progress = () => container.querySelector('[role="progressbar"]');
      expect(progress()?.getAttribute("aria-valuenow")).toBe("0");
      expect(container.textContent).not.toContain("4 byte");

      // The tray sets its previews in a microtask of its own, so each update is waited for.
      act(() => hold.setProgress("e1", 0.6));
      await waitFor(() => expect(progress()?.getAttribute("aria-valuenow")).toBe("60"));
      expect(progress()?.getAttribute("aria-label")).toBe("Uploading notes.pdf");

      // Once sent, the file's size shows in its place again.
      act(() => hold.markSent());
      await waitFor(() => expect(progress()).toBeNull());
      expect(container.textContent).toContain("4 byte");
    } finally {
      unmount();
      hold.release();
      chatStoreActions.setEditMessage(null);
    }
  });
});
