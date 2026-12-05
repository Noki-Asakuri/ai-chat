import { api } from "@ai-chat/backend/convex/_generated/api";
import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";

import { getConvexReactClient } from "./client";

import { tryCatch } from "../utils";

const convexClient = getConvexReactClient();

/** PUTs `file` to `url`, reporting the share of its bytes sent so far, from 0 to 1. */
function putFile(url: string, file: File, onProgress: (progress: number) => void): Promise<void> {
  // fetch() can't report how much of a request body is sent, so this uses XMLHttpRequest.
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.setRequestHeader("Content-Type", file.type);

    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) resolve();
      else reject(new Error(`Failed to upload file: ${request.statusText || request.status}`));
    });
    request.addEventListener("error", () => reject(new Error("Failed to upload file: network error")));
    request.addEventListener("abort", () => reject(new Error("Failed to upload file: aborted")));

    request.send(file);
  });
}

export async function uploadFileToR2(
  file: File,
  data: { threadId: Id<"threads">; fileId: string },
  onProgress: (progress: number) => void = () => {},
) {
  const { url, key: filePath } = await convexClient.mutation(
    api.functions.files.generateAttachmentUploadUrl,
    { mimeType: file.type, ...data },
  );

  await putFile(url, file, onProgress);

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
