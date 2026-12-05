import { api } from "@ai-chat/backend/convex/_generated/api";
import type { Doc, Id } from "@ai-chat/backend/convex/_generated/dataModel";
import { splitMessageTokens, toPlainMessageText } from "@ai-chat/shared/chat/message-content";
import { z } from "zod/v4";

import { consumeUIMessageStreamResponse } from "./stream-handler";
import { isAbortError } from "./server-function/chat-errors";

import { buildAttachmentUrl } from "../assets/urls";
import { FILE_TOKEN_TYPE, linkSentFileChips, parseComposerInput } from "./composer-tokens";
import { getConvexReactClient } from "../convex/client";
import { uploadCancelledError, uploadFileToR2 } from "../convex/upload-files";
import { messageStoreActions } from "../store/messages-store";
import type { SendingUploadsHold } from "./sending-uploads";
import type { ChatMessage, UIChatMessage, UserAttachment } from "../types";
import { format } from "../utils";

const errorResponseSchema = z
  .object({
    error: z.object({ message: z.string().optional() }).optional(),
    message: z.string().optional(),
  })
  .loose();

function normalizeError(cause: unknown): Error {
  if (cause instanceof Error) return cause;
  return new Error(String(cause));
}

function extractErrorMessageFromBody(body: string): string | null {
  const result = errorResponseSchema.safeParse(JSON.parse(body));
  if (!result.success) return null;

  const message = result.data.error?.message ?? result.data.message;
  return message && message.length > 0 ? message : null;
}

function getErrorFallbackMessage(status: number): string {
  if (status >= 500) {
    return "The server failed to process the request. Please try again.";
  }

  return `Request failed with status ${status}.`;
}

export class ChatStreamHttpError extends Error {
  readonly status: number;

  constructor(options: { status: number; message: string }) {
    super(options.message);
    this.name = "ChatStreamHttpError";
    this.status = options.status;
  }
}

export type AttachmentDetails = Pick<Doc<"attachments">, "name" | "size" | "mimeType" | "path">;

type UIConvertibleMessage = Pick<ChatMessage, "messageId" | "role" | "parts" | "metadata"> & {
  /** The files sent with the message; each is matched to its file part by URL. */
  attachments: ReadonlyArray<AttachmentDetails>;
};

export async function readResponseErrorMessage(response: Response): Promise<string> {
  const fallback = getErrorFallbackMessage(response.status);

  let bodyText = "";
  try {
    bodyText = await response.text();
  } catch {
    return fallback;
  }

  const trimmedBody = bodyText.trim();
  if (trimmedBody.length === 0) return fallback;

  try {
    const parsedMessage = extractErrorMessageFromBody(trimmedBody);
    if (parsedMessage) return parsedMessage;
  } catch {
    // The response is plain text rather than JSON.
  }

  return trimmedBody;
}

export function convertToUIChatMessages(messages: UIConvertibleMessage[]): UIChatMessage[] {
  return messages.map((message): UIChatMessage => {
    // SAFETY: Convex validates persisted message parts with AISDKParts, which mirrors UIMessagePart.
    // eslint-disable-next-line typescript/no-unsafe-type-assertion
    const parts = message.parts as UIChatMessage["parts"];

    if (message.role !== "user") {
      return { id: message.messageId, role: message.role, parts, metadata: message.metadata };
    }

    // User text is stored with composer chips as `[@label](type:value)`; the model reads the labels.
    const plainParts = parts.flatMap((part): UIChatMessage["parts"] => {
      if (part.type !== "text") return [part];

      // Providers reject empty text blocks, e.g. from a message that was only attachments.
      const text = toPlainMessageText(part.text);
      return text.trim() ? [{ ...part, text }] : [];
    });

    return {
      id: message.messageId,
      role: message.role,
      parts: withFileDetails(plainParts, message.attachments),
      metadata: message.metadata,
    };
  });
}

/** A file a user message is sent with. `uploadId` is its id in the composer's tray, if it was added there. */
export type SentAttachment = AttachmentDetails & { attachmentId: Id<"attachments">; uploadId?: string };

type UserMessageParts = {
  /** What the message is saved with, chips included. */
  displayParts: ChatMessage["parts"];
  /** What the model reads: plain text, a list of the files, and the files. */
  requestParts: UIChatMessage["parts"];
};

/**
 * The parts a user message is saved with, and the parts the model reads for it. Chips of the
 * files sent point at their saved attachments; chips of files still uploading (`uploadingIds`, by
 * tray id) stay as they are; chips of anything else become plain names.
 */
export function buildUserMessageParts(
  displayText: string,
  attachments: ReadonlyArray<SentAttachment>,
  uploadingIds?: ReadonlySet<string>,
): UserMessageParts {
  const attachmentIdByUploadId = new Map(
    attachments.flatMap((attachment) =>
      attachment.uploadId ? [[attachment.uploadId, attachment.attachmentId] as const] : [],
    ),
  );
  const text = linkSentFileChips(
    displayText,
    attachmentIdByUploadId,
    attachments.map((attachment) => attachment.attachmentId),
    uploadingIds,
  );
  // Text that is only chips of files sent with the message adds nothing to the files themselves.
  const onlySentFiles = splitMessageTokens(text).every((segment) =>
    segment.kind === "token" ? segment.type === FILE_TOKEN_TYPE : segment.text.trim() === "",
  );
  const savedText = onlySentFiles ? "" : text;
  const plainText = onlySentFiles ? "" : parseComposerInput(text).text;
  const fileParts = attachments.map((attachment) => ({
    type: "file" as const,
    url: buildAttachmentUrl(attachment.path, attachment.mimeType),
    mediaType: attachment.mimeType,
    filename: attachment.name,
  }));

  // Providers reject empty text blocks, so a message of only files carries just its files.
  return {
    displayParts: [
      ...(savedText ? [{ type: "text" as const, text: savedText, state: "done" as const }] : []),
      ...fileParts,
    ],
    requestParts: withFileDetails(
      [...(plainText ? [{ type: "text" as const, text: plainText }] : []), ...fileParts],
      attachments,
    ),
  };
}

type LinkSentUploadsOptions = {
  displayText: string;
  /** Past files, saved with the message when it was first saved. */
  referencedAttachments: SentAttachment[];
  /** Files added in the composer, first saved as `upload` chips and held for their previews. */
  uploads: UserAttachment[];
  /** Uploads the files, all or none; see `uploadUserAttachment`. */
  upload: (uploads: UserAttachment[]) => Promise<SentAttachment[]>;
  /** Saves the message again with these parts and files. */
  save: (update: { parts: ChatMessage["parts"]; attachmentIds: Array<Id<"attachments">> }) => Promise<void>;
  /** Deletes uploaded files the message couldn't be saved with. */
  discard: (attachmentIds: Array<Id<"attachments">>) => Promise<void>;
  /** The held files, marked as sent, failed or cancelled once that's known. */
  hold: Pick<SendingUploadsHold, "markSent" | "markFailed" | "markCancelled">;
};

/**
 * Uploads a sent message's added files and saves the message with its chips pointing at them,
 * returning what the model reads for it. If that fails or is cancelled, no added file is kept: the
 * held files are marked as failed or cancelled, the message is saved with their chips as their
 * names, as for any file not sent, and the error is thrown on.
 */
export async function linkSentUploads({
  displayText,
  referencedAttachments,
  uploads,
  upload,
  save,
  discard,
  hold,
}: LinkSentUploadsOptions): Promise<UIChatMessage["parts"]> {
  let uploaded: SentAttachment[] = [];
  try {
    uploaded = await upload(uploads);
    const sentAttachments = [...referencedAttachments, ...uploaded];
    const { displayParts, requestParts } = buildUserMessageParts(displayText, sentAttachments);

    if (sentAttachments.length > 0) {
      await save({
        parts: displayParts,
        attachmentIds: sentAttachments.map((attachment) => attachment.attachmentId),
      });
    }
    hold.markSent();
    return requestParts;
  } catch (error) {
    // Only the files that failed show as failed; the rest weren't sent either.
    if (error instanceof AttachmentUploadError) {
      hold.markFailed(error.failedUploads.map((item) => item.id));
    } else if (!isAbortError(error)) {
      hold.markFailed();
    }
    hold.markCancelled();
    if (uploads.length > 0) {
      try {
        await save({
          parts: buildUserMessageParts(displayText, referencedAttachments).displayParts,
          attachmentIds: referencedAttachments.map((attachment) => attachment.attachmentId),
        });
      } catch (revertError) {
        console.error("[Chat] Failed to unlink chips of files not uploaded", revertError);
      }
    }
    // Uploaded, but the message couldn't be saved with them, so they'd be left unused.
    if (uploaded.length > 0) {
      try {
        await discard(uploaded.map((attachment) => attachment.attachmentId));
      } catch (discardError) {
        console.error("[Chat] Failed to delete files the message wasn't saved with", discardError);
      }
    }
    throw error;
  }
}

/**
 * File parts carry only a file's contents, so this names each one and lists every file's name,
 * type and size in a text part placed just before the files.
 */
function urlPath(url: string): string {
  const path = url.split(/[?#]/, 1)[0] ?? url;
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

function withFileDetails(
  parts: UIChatMessage["parts"],
  attachments: ReadonlyArray<AttachmentDetails>,
): UIChatMessage["parts"] {
  const attachmentByUrl = new Map(
    attachments.map((attachment) => [buildAttachmentUrl(attachment.path, attachment.mimeType), attachment]),
  );
  // A saved file part keeps the URL it was sent with, so if URLs are built differently later, it
  // still matches its attachment by the path at the URL's end.
  const attachmentFor = (url: string) =>
    attachmentByUrl.get(url) ??
    attachments.find((attachment) => urlPath(url).endsWith(`/${attachment.path}`));
  const described: AttachmentDetails[] = [];

  const named = parts.map((part) => {
    if (part.type !== "file") return part;

    const attachment = attachmentFor(part.url);
    if (!attachment) return part;

    described.push(attachment);
    return { ...part, filename: part.filename ?? attachment.name };
  });

  const description = describeAttachments(described);
  if (!description) return named;

  const firstFileIndex = named.findIndex((part) => part.type === "file");
  return named.toSpliced(firstFileIndex, 0, { type: "text", text: description });
}

const toListText = (text: string): string =>
  text
    .replaceAll(/[\s\p{Cc}\u2028\u2029]+/gu, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .trim();

export function describeAttachments(attachments: ReadonlyArray<AttachmentDetails>): string | null {
  if (attachments.length === 0) return null;

  // A name is one line of plain text, so it can't end the list or start a line of its own.
  const lines = attachments.map(
    (attachment) =>
      `- ${toListText(attachment.name)} (${toListText(attachment.mimeType) || "unknown type"}, ${format.size(attachment.size)})`,
  );
  return `<attached_files>\n${lines.join("\n")}\n</attached_files>`;
}

export async function processStreamResponse(
  response: Response,
  messageId: Id<"messages">,
  threadId: Id<"threads">,
  expectedController?: AbortController,
): Promise<void> {
  if (!response.ok) {
    const errorMessage = await readResponseErrorMessage(response);

    throw new ChatStreamHttpError({
      status: response.status,
      message: errorMessage,
    });
  }

  let streamError: Error | null = null;

  await consumeUIMessageStreamResponse<UIChatMessage>({
    response,
    onEvent(event) {
      if (event.type === "message") {
        messageStoreActions.setMessageParts(
          threadId,
          messageId,
          // SAFETY: UIChatMessage parts and the persisted AISDKParts validator model the same wire format.
          // eslint-disable-next-line typescript/no-unsafe-type-assertion
          event.message.parts as ChatMessage["parts"],
        );
      }

      if (event.type === "done") {
        messageStoreActions.removeController(threadId, expectedController);
      }

      if (event.type === "error" && streamError === null) {
        streamError = normalizeError(event.error);
      }
    },
  });

  if (streamError) {
    throw streamError;
  }
}

type UploadedAttachment = SentAttachment & { uploadId: string };

/**
 * Some of a message's added files didn't upload. Its other files didn't go either: none of them is
 * kept, as the message can't be sent with only some of them.
 */
export class AttachmentUploadError extends Error {
  /** The files that failed to upload themselves, not those stopped because they did. */
  readonly failedUploads: ReadonlyArray<UserAttachment>;

  constructor(failedUploads: ReadonlyArray<UserAttachment>, options?: ErrorOptions) {
    super(`Couldn't upload ${listFileNames(failedUploads.map((upload) => upload.file.name))}.`, options);
    this.name = "AttachmentUploadError";
    this.failedUploads = failedUploads;
  }
}

const fileNameList = new Intl.ListFormat("en", { type: "conjunction" });

function listFileNames(names: ReadonlyArray<string>): string {
  return fileNameList.format(names);
}

/**
 * A file's name as inline code, so a rendered error shows it as typed: Markdown, math and character
 * references aren't read inside a code span, and copied, the error still reads plainly. The fence
 * is longer than any run of backticks in the name, and padded when the name starts or ends with one.
 */
function inlineCode(text: string): string {
  const longestRun = Math.max(0, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(longestRun + 1);
  const padding = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${padding}${text}${padding}${fence}`;
}

/**
 * Why a message wasn't sent when its files couldn't be. As `markdown`, for the error its reply
 * shows, file names are set as inline code so they show as typed; as `text`, for a toast, they're
 * left as is.
 */
export function getUploadFailureMessage(error: Error, output: "markdown" | "text"): string {
  if (error instanceof AttachmentUploadError) {
    const name = (upload: UserAttachment) =>
      output === "markdown" ? inlineCode(upload.file.name) : upload.file.name;
    const names = listFileNames(error.failedUploads.map(name));
    const subject = error.failedUploads.length === 1 ? "the file" : "the files";
    return `Couldn't upload ${names}, so this message wasn't sent. Edit it to add ${subject} again.`;
  }
  return "Couldn't attach your files, so this message wasn't sent. Edit it to add them again.";
}

type UploadUserAttachmentOptions = {
  /** Called as each file's bytes are sent, with its tray id and the share sent, from 0 to 1. */
  onProgress?: (uploadId: string, progress: number) => void;
  /** Cancels the uploads, which then reject with an `AbortError`. */
  signal?: AbortSignal;
};

type FileUploadResult = {
  attachment: UserAttachment;
  /** Its saved attachment, if one was created, even when its upload didn't finish. */
  docId?: Id<"attachments">;
  uploaded?: UploadedAttachment;
  error?: unknown;
};

/**
 * Uploads `attachments` and saves each as an attachment of thread `threadId`. Either all of them
 * are, or none: when one fails, the rest are stopped and every one saved is deleted, then this
 * throws an `AttachmentUploadError` naming the files that failed. Cancelled by `signal`, it deletes
 * them too and throws an `AbortError`.
 */
export async function uploadUserAttachment(
  attachments: UserAttachment[],
  threadId: Id<"threads">,
  { onProgress, signal }: UploadUserAttachmentOptions = {},
): Promise<UploadedAttachment[]> {
  if (signal?.aborted) throw uploadCancelledError();

  const convexClient = getConvexReactClient();
  // Aborted by `signal`, or by the first file to fail, as the others won't be sent without it.
  const batch = new AbortController();
  const stopBatch = () => batch.abort();
  if (signal?.aborted) stopBatch();
  else signal?.addEventListener("abort", stopBatch, { once: true });

  async function stopOthersOnFailure<T>(promise: Promise<T>): Promise<T> {
    try {
      return await promise;
    } catch (error) {
      if (!isAbortError(error)) stopBatch();
      throw error;
    }
  }

  async function createAttachmentAndUploadToR2(attachment: UserAttachment): Promise<FileUploadResult> {
    const createAttachmentPromise = convexClient.mutation(api.functions.attachments.createAttachment, {
      id: attachment.id,
      name: attachment.file.name,
      size: attachment.file.size,
      mimeType: attachment.file.type,
      threadId: threadId,
      source: "user",
      type: attachment.type,
    });

    const uploadFilePromise = uploadFileToR2(
      attachment.file,
      { fileId: attachment.id, threadId },
      { onProgress: onProgress && ((progress) => onProgress(attachment.id, progress)), signal: batch.signal },
    );

    // Both are waited for, so an attachment saved for a file that didn't upload is known, and deleted.
    const [created, uploaded] = await Promise.allSettled([
      stopOthersOnFailure(createAttachmentPromise),
      stopOthersOnFailure(uploadFilePromise),
    ]);
    const docId = created.status === "fulfilled" ? created.value.docId : undefined;
    if (created.status === "rejected") return { attachment, docId, error: created.reason };
    if (uploaded.status === "rejected") return { attachment, docId, error: uploaded.reason };

    return {
      attachment,
      docId,
      uploaded: {
        uploadId: attachment.id,
        attachmentId: created.value.docId,
        name: attachment.file.name,
        size: attachment.file.size,
        mimeType: attachment.file.type,
        path: uploaded.value,
      },
    };
  }

  const results = await Promise.all(attachments.map(createAttachmentAndUploadToR2));
  signal?.removeEventListener("abort", stopBatch);

  const uploaded = results.flatMap((result) => result.uploaded ?? []);
  if (uploaded.length === attachments.length && !signal?.aborted) return uploaded;

  const savedIds = results.flatMap((result) => result.docId ?? []);
  if (savedIds.length > 0) {
    try {
      await convexClient.mutation(api.functions.attachments.deleteAttachments, { attachmentIds: savedIds });
    } catch (error) {
      console.error("[Chat] Failed to delete the attachments of files not sent", error);
    }
  }

  if (signal?.aborted) throw uploadCancelledError();
  const failed = results.filter((result) => result.error !== undefined && !isAbortError(result.error));
  if (failed.length === 0)
    throw results.find((result) => result.error !== undefined)?.error ?? uploadCancelledError();
  throw new AttachmentUploadError(
    failed.map((result) => result.attachment),
    { cause: failed[0]?.error },
  );
}
