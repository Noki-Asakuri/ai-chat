import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";
import { z } from "zod/v4";

import { testId } from "@/test/fixtures";
import type { UserAttachment } from "../types";

/** What the uploads' mutations are called with that the fake reads. */
const mutationArgsSchema = z
  .object({
    id: z.string().optional(),
    fileId: z.string().optional(),
    attachmentIds: z.array(z.string()).optional(),
  })
  .loose();
type MutationCall = { name: string; args: z.infer<typeof mutationArgsSchema> };

const calls: MutationCall[] = [];
/** Mutations that fail, by function name and the file id they're called for. */
let failingMutations: Array<{ name: string; fileId: string }> = [];

const fakeClient: Pick<ConvexReactClient, "mutation"> = {
  mutation: async (reference, rawArgs) => {
    const name = getFunctionName(reference);
    const args = mutationArgsSchema.parse(rawArgs);
    calls.push({ name, args });
    const fileId = args.id ?? args.fileId;
    if (failingMutations.some((failure) => failure.name === name && failure.fileId === fileId)) {
      throw new Error(`${name} failed`);
    }

    if (name.endsWith(":createAttachment")) return { docId: `doc_${args.id}` };
    if (name.endsWith(":generateAttachmentUploadUrl")) {
      return { url: `https://r2.test/${args.fileId}`, key: `u/t/${args.fileId}` };
    }
    return null;
  },
};

await mock.module("../convex/client", () => ({ getConvexReactClient: () => fakeClient }));

/** A stand-in for XMLHttpRequest whose uploads the test finishes, fails or watches being aborted. */
class FakeRequest extends EventTarget {
  static sent: FakeRequest[] = [];
  readonly upload = new EventTarget();
  url = "";
  status = 0;
  statusText = "";
  aborted = false;

  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  send() {
    FakeRequest.sent.push(this);
  }
  abort() {
    this.aborted = true;
    this.dispatchEvent(new Event("abort"));
  }

  progress(loaded: number, total: number) {
    this.upload.dispatchEvent(
      Object.assign(new Event("progress"), { lengthComputable: true, loaded, total }),
    );
  }
  succeed() {
    this.status = 200;
    this.dispatchEvent(new Event("load"));
  }
  fail() {
    this.dispatchEvent(new Event("error"));
  }
}

const OriginalXMLHttpRequest = globalThis.XMLHttpRequest;
function setXMLHttpRequest(value: typeof XMLHttpRequest | typeof FakeRequest) {
  // putFile only uses the parts of XMLHttpRequest the fake has.
  Object.defineProperty(globalThis, "XMLHttpRequest", { value, configurable: true, writable: true });
}
beforeEach(() => setXMLHttpRequest(FakeRequest));
afterEach(() => {
  setXMLHttpRequest(OriginalXMLHttpRequest);
  FakeRequest.sent = [];
  calls.length = 0;
  failingMutations = [];
});
afterAll(() => mock.restore());

const { AttachmentUploadError, uploadUserAttachment } = await import("./shared");

const threadId = (value: string) => testId<"threads">(value);

const file = (id: string): UserAttachment => ({
  id,
  file: new File(["%PDF"], `${id}.pdf`, { type: "application/pdf" }),
  type: "pdf",
});

/** Lets the uploads' mutations settle and their requests be sent: every microtask runs before a timer. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function requestFor(id: string): FakeRequest {
  const request = FakeRequest.sent.find((item) => item.url.endsWith(`/${id}`));
  if (!request) throw new Error(`Expected an upload request for ${id}`);
  return request;
}

const deletedIds = () =>
  calls
    .filter((call) => call.name.endsWith(":deleteAttachments"))
    .flatMap((call) => call.args.attachmentIds ?? [])
    .toSorted((left, right) => left.localeCompare(right));

async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error("Expected the promise to reject with an Error");
}

describe("uploadUserAttachment", () => {
  test("uploads every file, reporting each one's progress", async () => {
    const progress: Array<[string, number]> = [];
    const uploading = uploadUserAttachment([file("a"), file("b")], threadId("t1"), {
      onProgress: (id, share) => progress.push([id, share]),
    });
    await settle();

    requestFor("a").progress(1, 4);
    requestFor("a").succeed();
    requestFor("b").succeed();

    expect((await uploading).map((item) => [item.uploadId, item.attachmentId, item.path])).toEqual([
      ["a", "doc_a", "u/t/a"],
      ["b", "doc_b", "u/t/b"],
    ]);
    expect(progress).toEqual([["a", 0.25]]);
    expect(deletedIds()).toEqual([]);
  });

  test("when one file fails, stops the rest, deletes what was saved and names only the failed file", async () => {
    const rejected = rejectionOf(uploadUserAttachment([file("a"), file("b"), file("c")], threadId("t1")));
    await settle();

    requestFor("a").succeed();
    requestFor("b").fail();

    const error = await rejected;
    expect(error).toBeInstanceOf(AttachmentUploadError);
    if (!(error instanceof AttachmentUploadError)) return;
    expect(error.failedUploads.map((upload) => upload.id)).toEqual(["b"]);
    expect(error.message).toBe("Couldn't upload b.pdf.");

    // The file still uploading was stopped, not left to finish.
    expect(requestFor("c").aborted).toBe(true);
    expect(deletedIds()).toEqual(["doc_a", "doc_b", "doc_c"]);
  });

  test("a file whose attachment can't be saved fails too, and the others' attachments are deleted", async () => {
    failingMutations = [{ name: "functions/attachments:createAttachment", fileId: "b" }];
    const error = await rejectionOf(uploadUserAttachment([file("a"), file("b")], threadId("t1")));

    expect(error).toBeInstanceOf(AttachmentUploadError);
    if (!(error instanceof AttachmentUploadError)) return;
    expect(error.failedUploads.map((upload) => upload.id)).toEqual(["b"]);
    expect(deletedIds()).toEqual(["doc_a"]);
    // The uploads were stopped, not left to finish.
    expect(FakeRequest.sent.every((request) => request.aborted)).toBe(true);
  });

  test("stopping the send aborts the uploads, deletes what was saved and rejects as a cancel", async () => {
    const controller = new AbortController();
    const rejected = rejectionOf(
      uploadUserAttachment([file("a"), file("b")], threadId("t1"), { signal: controller.signal }),
    );
    await settle();
    requestFor("a").succeed();

    controller.abort("User aborted");

    const error = await rejected;
    expect(error).toBeInstanceOf(DOMException);
    expect(error instanceof DOMException && error.name).toBe("AbortError");
    expect(requestFor("b").aborted).toBe(true);
    expect(deletedIds()).toEqual(["doc_a", "doc_b"]);
  });

  test("a send already stopped uploads nothing", async () => {
    const controller = new AbortController();
    controller.abort();

    const error = await rejectionOf(
      uploadUserAttachment([file("a")], threadId("t1"), { signal: controller.signal }),
    );
    expect(error instanceof DOMException && error.name).toBe("AbortError");
    expect(calls).toEqual([]);
  });
});
