import { api } from "@ai-chat/backend/convex/_generated/api";
import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";

import { getConvexReactClient } from "./client";

import { tryCatch } from "../utils";

const convexClient = getConvexReactClient();

/**
 * The error an upload stopped by its signal rejects with. It's an `AbortError`, as from fetch(), so
 * callers treat it as a cancel whatever reason the signal was aborted with.
 */
export function uploadCancelledError(): DOMException {
  return new DOMException("The upload was cancelled.", "AbortError");
}

function throwIfCancelled(signal: AbortSignal | undefined) {
  if (signal?.aborted) throw uploadCancelledError();
}

/** PUTs `file` to `url`, reporting the share of its bytes sent so far, from 0 to 1. */
function putFile(
  url: string,
  file: File,
  onProgress: (progress: number) => void,
  signal: AbortSignal | undefined,
): Promise<void> {
  // fetch() can't report how much of a request body is sent, so this uses XMLHttpRequest.
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(uploadCancelledError());
      return;
    }

    const request = new XMLHttpRequest();
    const cancel = () => request.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    const settle = (error?: Error) => {
      signal?.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve();
    };

    request.open("PUT", url);
    request.setRequestHeader("Content-Type", file.type);

    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) settle();
      else settle(new Error(`Failed to upload file: ${request.statusText || request.status}`));
    });
    request.addEventListener("error", () => settle(new Error("Failed to upload file: network error")));
    request.addEventListener("abort", () => settle(uploadCancelledError()));

    request.send(file);
  });
}

type UploadFileOptions = {
  /** Called as the file's bytes are sent, with the share sent, from 0 to 1. */
  onProgress?: (progress: number) => void;
  /** Cancels the upload, which then rejects with `uploadCancelledError()`. */
  signal?: AbortSignal;
};

export async function uploadFileToR2(
  file: File,
  data: { threadId: Id<"threads">; fileId: string },
  { onProgress = () => {}, signal }: UploadFileOptions = {},
) {
  throwIfCancelled(signal);
  const { url, key: filePath } = await convexClient.mutation(
    api.functions.files.generateAttachmentUploadUrl,
    { mimeType: file.type, ...data },
  );

  await putFile(url, file, onProgress, signal);

  await convexClient.mutation(api.functions.files.syncMetadata, { key: filePath });
  return filePath;
}

/**
 * Upload an AI Profile image to R2 via a pre-signed URL.
 * Returns the R2 key that should be saved on the profile (imageKey).
 */
export async function uploadAiProfileImage(file: File) {
  const { url, key } = await convexClient.mutation(
    api.functions.profiles.generateAiProfileUploadUrl,
  );

  const [, error] = await tryCatch(async () => {
    const result = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": file.type },
      body: file,
    });

    if (!result.ok) throw new Error(`Failed to upload AI Profile image: ${result.statusText}`);
  });

  if (error) throw error;

  // The file is stored now; if recording it fails, remove it so nothing is left behind.
  const [, syncError] = await tryCatch(convexClient.mutation(api.functions.files.syncMetadata, { key }));
  if (syncError) {
    const [, discardError] = await tryCatch(
      convexClient.mutation(api.functions.profiles.discardProfileImage, { imageKey: key }),
    );
    if (discardError) console.error("[Profiles] Failed to discard an unsaved image", discardError);
    throw syncError;
  }
  return key;
}
