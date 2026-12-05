import { afterAll, describe, expect, jest, mock, setDefaultTimeout, test } from "bun:test";

setDefaultTimeout(20_000);

await import("@/test/dom");
const { act, render } = await import("@testing-library/react");

await mock.module("@/lib/assets/urls", () => ({
  buildAttachmentUrl: (path: string) => `https://files.test/${path}`,
  buildImageAssetUrl: (path: string) => `https://assets.test/${path}`,
  buildImageThumbnailUrl: (url: string) => url,
  toRawFileUrl: (url: string) => url,
}));

const { MessageAttachmentsDisplay, THUMBNAIL_FADE_MS, usePendingUploads } = await import(
  "./message-attachments-display"
);
const { holdSendingUploads, useMessageSendingUploads } = await import("@/lib/chat/sending-uploads");
const { fireEvent } = await import("@testing-library/react");

afterAll(() => mock.restore());

type Attachments = Parameters<typeof MessageAttachmentsDisplay>[0]["attachments"];
const userRole = "user" as const;

function Display({ messageId, attachments }: { messageId: string; attachments: Attachments }) {
  const pendingUploads = usePendingUploads({ messageId, attachments });
  const parts = attachments.map((attachment) => ({
    type: "file" as const,
    url: `https://files.test/${attachment.path}`,
    mediaType: attachment.mimeType,
  }));

  return (
    <MessageAttachmentsDisplay
      messageId={messageId}
      role={userRole}
      parts={parts}
      attachments={attachments}
      pendingUploads={pendingUploads}
    />
  );
}

const pdf = new File(["%PDF"], "notes.pdf", { type: "application/pdf" });
const tiles = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[data-slot="message-pending-attachment"]')];

function attachmentId(value: string): Attachments[number]["_id"] {
  // SAFETY: The display only carries the id along, so a plain string can stand in for a document id.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return value as Attachments[number]["_id"];
}

function threadId(value: string): Attachments[number]["threadId"] {
  // SAFETY: As above, for the thread the attachment belongs to.
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return value as Attachments[number]["threadId"];
}

const saved = (id: string, file: Pick<Attachments[number], "name" | "mimeType" | "path" | "type">): Attachments[number] => ({
  _id: attachmentId(`att_${id}`),
  _creationTime: 0,
  id,
  size: 4,
  source: "user",
  userId: "user1",
  threadId: threadId("thread1"),
  ...file,
});
const savedPdf = (id: string) =>
  saved(id, { name: "notes.pdf", mimeType: "application/pdf", path: "u/t/a.pdf", type: "pdf" });

describe("MessageAttachmentsDisplay", () => {
  test("shows a file still uploading as a tile with its progress", () => {
    const hold = holdSendingUploads("m1", [{ id: "u1", file: pdf, type: "pdf" }]);
    const { container, unmount } = render(<Display messageId="m1" attachments={[]} />);
    try {
      const [tile] = tiles(container);
      expect(tile?.dataset.status).toBe("uploading");
      expect(tile?.textContent).toContain("notes.pdf");

      act(() => hold.setProgress("u1", 0.42));
      const progress = tile?.querySelector('[role="progressbar"]');
      expect(progress?.getAttribute("aria-valuenow")).toBe("42");
      expect(progress?.getAttribute("aria-label")).toBe("Uploading notes.pdf");
    } finally {
      unmount();
      hold.release();
    }
  });

  test("shows a file that failed to upload as failed", () => {
    const hold = holdSendingUploads("m2", [{ id: "u2", file: pdf, type: "pdf" }]);
    const { container, unmount } = render(<Display messageId="m2" attachments={[]} />);
    try {
      act(() => hold.markFailed());

      const [tile] = tiles(container);
      expect(tile?.dataset.status).toBe("failed");
      expect(tile?.querySelector("output")?.textContent).toBe("Upload failed");
      expect(tile?.querySelector('[role="progressbar"]')).toBeNull();
    } finally {
      unmount();
      hold.release();
    }
  });

  test("shows only the file that failed as failed, and the others as not sent", () => {
    const png = new File(["png"], "cat.png", { type: "image/png" });
    const hold = holdSendingUploads("m8", [
      { id: "u8", file: pdf, type: "pdf" },
      { id: "u9", file: png, type: "image" },
    ]);
    const { container, unmount } = render(<Display messageId="m8" attachments={[]} />);
    try {
      act(() => {
        hold.markFailed(["u8"]);
        hold.markCancelled();
      });

      const [failed, notSent] = tiles(container);
      expect(failed?.dataset.status).toBe("failed");
      expect(failed?.querySelector("output")?.textContent).toBe("Upload failed");
      expect(notSent?.dataset.status).toBe("cancelled");
      expect(notSent?.querySelector("output")?.textContent).toBe("Not sent");
      expect(notSent?.title).toBe("cat.png wasn't sent");
      expect(notSent?.className).not.toContain("border-destructive");
      expect(notSent?.querySelector('[role="progressbar"]')).toBeNull();
    } finally {
      unmount();
      hold.release();
    }
  });

  test("keeps a sent file's tile until the message shows the saved file", () => {
    const hold = holdSendingUploads("m3", [{ id: "u3", file: pdf, type: "pdf" }]);
    const { container, rerender, unmount } = render(<Display messageId="m3" attachments={[]} />);
    try {
      act(() => hold.markSent());
      expect(tiles(container)).toHaveLength(1);

      rerender(<Display messageId="m3" attachments={[savedPdf("u3")]} />);
      expect(tiles(container)).toHaveLength(0);
    } finally {
      unmount();
      hold.release();
    }
  });

  test("shows only the files of its own message", () => {
    const hold = holdSendingUploads("m4", [{ id: "u4", file: pdf, type: "pdf" }]);
    const { container, unmount } = render(<Display messageId="other" attachments={[]} />);
    try {
      expect(container.innerHTML).toBe("");
    } finally {
      unmount();
      hold.release();
    }
  });

  test("keeps the local image under a sent file's thumbnail until it has loaded", () => {
    const png = new File(["png"], "cat.png", { type: "image/png" });
    const hold = holdSendingUploads("m5", [{ id: "u5", file: png, type: "image" }]);
    const savedImage = saved("u5", { name: "cat.png", mimeType: "image/png", path: "u/t/cat.png", type: "image" });
    const { container, rerender, unmount } = render(<Display messageId="m5" attachments={[]} />);
    try {
      act(() => hold.markSent());
      rerender(<Display messageId="m5" attachments={[savedImage]} />);

      expect(tiles(container)).toHaveLength(0);
      const thumbnail = container.querySelector<HTMLImageElement>('img[src="https://files.test/u/t/cat.png"]');
      const local = () => [...container.querySelectorAll("img")].find((image) => image !== thumbnail);
      expect(thumbnail?.className).toContain("opacity-0");
      expect(local()?.getAttribute("src")).toStartWith("blob:");

      // It stays under the thumbnail as that fades in, so nothing blanks in between, then goes.
      jest.useFakeTimers();
      fireEvent.load(thumbnail!);
      expect(thumbnail?.className).toContain("opacity-100");
      expect(local()).toBeDefined();

      act(() => {
        jest.advanceTimersByTime(THUMBNAIL_FADE_MS + 100);
      });
      expect(local()).toBeUndefined();
    } finally {
      jest.useRealTimers();
      unmount();
      hold.release();
    }
  });

  test("re-renders only the message whose file made progress", () => {
    const first = holdSendingUploads("m6", [{ id: "u6", file: pdf, type: "pdf" }]);
    const second = holdSendingUploads("m7", [{ id: "u7", file: pdf, type: "pdf" }]);
    const rendered = mock((_messageId: string) => {});
    function Counter({ messageId }: { messageId: string }) {
      useMessageSendingUploads(messageId);
      rendered(messageId);
      return null;
    }
    const { unmount } = render(
      <>
        <Counter messageId="m6" />
        <Counter messageId="m7" />
      </>,
    );
    try {
      act(() => first.setProgress("u6", 0.5));
      expect(rendered.mock.calls.map(([messageId]) => messageId)).toEqual(["m6", "m7", "m6"]);
    } finally {
      unmount();
      first.release();
      second.release();
    }
  });
});
