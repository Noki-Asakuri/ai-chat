import { describe, expect, setDefaultTimeout, test } from "bun:test";

setDefaultTimeout(30_000);

await import("@/test/dom");
const { render, waitFor } = await import("@testing-library/react");
const { StreamDownWrapper } = await import("./message-markdown");
const { AttachmentUploadError, getUploadFailureMessage } = await import("@/lib/chat/shared");

describe("an upload failure in a reply", () => {
  test("shows each failed file's name as typed, not as Markdown or math", async () => {
    const names = [
      "notes_$x+y$.pdf",
      "[c](d).pdf",
      String.raw`a&amp;b \(x\) &#36;.pdf`,
      "`code` *b* #1 ~x~ <i>.pdf",
      "a ``b`` c`",
    ];

    for (const name of names) {
      const error = new AttachmentUploadError([{ id: name, file: new File(["x"], name), type: "pdf" }]);
      const { container, unmount } = render(
        // eslint-disable-next-line jsx-a11y/aria-role -- Streamdown uses role as a message-domain prop.
        <StreamDownWrapper role="assistant" isAnimating={false}>
          {getUploadFailureMessage(error, "markdown")}
        </StreamDownWrapper>,
      );
      try {
        // eslint-disable-next-line no-await-in-loop -- Each name is rendered and checked in turn.
        await waitFor(() =>
          expect(container.textContent).toBe(
            `Couldn't upload ${name}, so this message wasn't sent. Edit it to add the file again.`,
          ),
        );
      } finally {
        unmount();
      }
    }
  });
});
