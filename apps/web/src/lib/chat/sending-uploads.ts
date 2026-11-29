import { useSyncExternalStore } from "react";

import type { UserAttachment } from "../types";

/**
 * Files of a message being sent, by their tray id, from when the message is saved until its chips
 * point at the uploaded attachments. The composer's tray is cleared on send, so the sent message's
 * chips preview their files from here meanwhile.
 */
const sendingUploads = new Map<string, UserAttachment>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Keeps `uploads` previewable until the returned function is called. */
export function holdSendingUploads(uploads: ReadonlyArray<UserAttachment>): () => void {
  for (const upload of uploads) sendingUploads.set(upload.id, upload);
  if (uploads.length > 0) notify();

  return () => {
    let released = false;
    for (const upload of uploads) {
      if (sendingUploads.get(upload.id) !== upload) continue;
      sendingUploads.delete(upload.id);
      released = true;
    }
    if (released) notify();
  };
}

export function getSendingUpload(id: string): UserAttachment | undefined {
  return sendingUploads.get(id);
}

/** The held file for `id`, kept current as files are held and let go of. */
export function useSendingUpload(id: string | undefined): UserAttachment | undefined {
  const read = () => (id === undefined ? undefined : sendingUploads.get(id));
  return useSyncExternalStore(subscribe, read, read);
}
