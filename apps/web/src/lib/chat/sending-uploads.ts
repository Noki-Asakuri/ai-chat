import { useSyncExternalStore } from "react";

import type { UserAttachment } from "../types";

/**
 * `failed`: the file itself didn't upload. `cancelled`: it wasn't sent either, because the send was
 * stopped or another of its files failed, which stops the rest.
 */
export type SendingUploadStatus = "uploading" | "sent" | "failed" | "cancelled";

/** A file added to a message being sent, previewed from the local file while it uploads. */
export type SendingUpload = {
  upload: UserAttachment;
  /** The `messageId` of the message it's sent with. */
  messageId: string;
  status: SendingUploadStatus;
  /** The share of its bytes sent, from 0 to 1, or null before any are. */
  progress: number | null;
};

/** How long a sent file stays previewable, so its message has time to show the saved file. */
export const SENT_UPLOAD_GRACE_MS = 30_000;

/**
 * Files of messages being sent, by their tray id, from when the message is saved until it shows
 * the uploaded files. The composer's tray is cleared on send, so the sent message previews its
 * files from here meanwhile. A file that failed to upload, or was cancelled, stays here, so its
 * message can show that it wasn't sent, until the message is edited or the page is reloaded.
 */
const sendingUploads = new Map<string, SendingUpload>();
const NO_UPLOADS: ReadonlyArray<SendingUpload> = [];
const uploadsByMessage = new Map<string, ReadonlyArray<SendingUpload>>();
const listeners = new Set<() => void>();

/**
 * Tells listeners the files of `messageIds` changed. Only those messages get a new list, so a
 * progress tick re-renders the message uploading, not every message with files held.
 */
function notify(messageIds: Iterable<string>) {
  for (const messageId of new Set(messageIds)) {
    const entries = [...sendingUploads.values()].filter((entry) => entry.messageId === messageId);
    if (entries.length > 0) uploadsByMessage.set(messageId, entries);
    else uploadsByMessage.delete(messageId);
  }

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The entry of `upload`, if still its own: a hold only changes its entries, not ones a later send replaced. */
function held(upload: UserAttachment): SendingUpload | undefined {
  const entry = sendingUploads.get(upload.id);
  return entry?.upload === upload ? entry : undefined;
}

export type SendingUploadsHold = {
  /** Records how much of the file with tray id `id` is sent, from 0 to 1. */
  setProgress: (id: string, progress: number) => void;
  /** The files are saved with their message; they're let go of once it has had time to show them. */
  markSent: () => void;
  /**
   * The files with tray ids `ids`, or all of them, failed to upload; their message keeps showing
   * them as failed.
   */
  markFailed: (ids?: Iterable<string>) => void;
  /** The files still uploading weren't sent, though they didn't fail themselves. */
  markCancelled: () => void;
  /** Lets go of the files at once, as when their message wasn't saved. */
  release: () => void;
};

/** Keeps `uploads`, sent with the message `messageId`, previewable while they upload. */
export function holdSendingUploads(
  messageId: string,
  uploads: ReadonlyArray<UserAttachment>,
): SendingUploadsHold {
  // A file held again by a later send moves to that send's message.
  const replacedMessageIds = uploads.flatMap((upload) => sendingUploads.get(upload.id)?.messageId ?? []);
  for (const upload of uploads) {
    sendingUploads.set(upload.id, { upload, messageId, status: "uploading", progress: null });
  }
  if (uploads.length > 0) notify([messageId, ...replacedMessageIds]);

  function update(change: (entry: SendingUpload) => SendingUpload | undefined) {
    let changed = false;
    for (const upload of uploads) {
      const entry = held(upload);
      if (!entry) continue;

      const next = change(entry);
      if (next === entry) continue;
      if (next) sendingUploads.set(upload.id, next);
      else sendingUploads.delete(upload.id);
      changed = true;
    }
    if (changed) notify([messageId]);
  }

  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    clearTimeout(releaseTimer);
    update(() => undefined);
  };

  return {
    setProgress: (id, progress) => {
      const upload = uploads.find((item) => item.id === id);
      const entry = upload && held(upload);
      if (!entry || entry.status !== "uploading" || entry.progress === progress) return;

      sendingUploads.set(id, { ...entry, progress });
      notify([messageId]);
    },
    markSent: () => {
      update((entry) => (entry.status === "uploading" ? { ...entry, status: "sent", progress: 1 } : entry));
      clearTimeout(releaseTimer);
      // Only sent files go then: one that wasn't sent stays until its message is edited.
      releaseTimer = setTimeout(
        () => update((entry) => (entry.status === "sent" ? undefined : entry)),
        SENT_UPLOAD_GRACE_MS,
      );
    },
    markFailed: (ids) => {
      const failedIds = ids === undefined ? undefined : new Set(ids);
      update((entry) =>
        entry.status === "uploading" && (failedIds?.has(entry.upload.id) ?? true)
          ? { ...entry, status: "failed" }
          : entry,
      );
    },
    markCancelled: () => {
      update((entry) => (entry.status === "uploading" ? { ...entry, status: "cancelled" } : entry));
    },
    release,
  };
}

/**
 * Lets go of every file held for the message `messageId`, as when it's edited: its files are then
 * whatever the edit saves, so a file that failed to upload with it no longer belongs to it. Files
 * with tray ids in `keepIds`, the ones the edit itself uploaded, are kept.
 */
export function forgetSendingUploads(messageId: string, keepIds: Iterable<string> = []): void {
  const kept = new Set(keepIds);
  const ids = [...sendingUploads].flatMap(([id, entry]) =>
    entry.messageId === messageId && !kept.has(id) ? [id] : [],
  );
  if (ids.length === 0) return;

  for (const id of ids) sendingUploads.delete(id);
  notify([messageId]);
}

export function getSendingUpload(id: string): SendingUpload | undefined {
  return sendingUploads.get(id);
}

/** The held file for tray id `id`, kept current as it uploads. */
export function useSendingUpload(id: string | undefined): SendingUpload | undefined {
  const read = () => (id === undefined ? undefined : sendingUploads.get(id));
  return useSyncExternalStore(subscribe, read, read);
}

/** The held files sent with the message `messageId`, in the order they were added. */
export function useMessageSendingUploads(messageId: string): ReadonlyArray<SendingUpload> {
  const read = () => uploadsByMessage.get(messageId) ?? NO_UPLOADS;
  return useSyncExternalStore(subscribe, read, () => NO_UPLOADS);
}
