import { useEffect } from "react";
import { z } from "zod/v4";

import { toast } from "@/components/ui/toast";
import { chatStoreActions } from "@/lib/store/chat-store";
import type { UserAttachment } from "@/lib/types";

export type UnsentDraft = { input: string; attachments: UserAttachment[] };
const savedDraftsSchema = z.array(z.object({ id: z.string(), input: z.string() }));
type SavedDraft = z.infer<typeof savedDraftsSchema>[number];

// The text of drafts that haven't reached their thread yet, kept from Enter until the message is
// added, so a reload can't lose one. Per tab, so another tab doesn't offer it too, and cleared on
// sign-out, so the next account can't see it. Files can't be stored, the same as for any draft.
const STORAGE_KEY = "unsent-drafts";

// The model of the chat whose composer is on screen, so a draft put back after moving to another
// chat keeps only the files that chat can read. Off a chat (in Settings) the check waits until one opens.
type ModelSource = { getState: () => { model: string } };
let composerSettings: ModelSource | undefined;
let checkFilesWhenComposerOpens = false;

// Drafts this page is still sending, and drafts with a toast on screen. Neither is offered again
// when a composer opens.
const sending = new Set<string>();
const offered = new Set<string>();

function readSaved(): SavedDraft[] {
  try {
    const parsed = savedDraftsSchema.safeParse(JSON.parse(globalThis.sessionStorage?.getItem(STORAGE_KEY) ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function writeSaved(drafts: SavedDraft[]) {
  try {
    if (drafts.length > 0) globalThis.sessionStorage?.setItem(STORAGE_KEY, JSON.stringify(drafts));
    else globalThis.sessionStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be blocked. The toast still holds the draft until it's closed.
  }
}

function forget(id: string) {
  sending.delete(id);
  offered.delete(id);
  writeSaved(readSaved().filter((draft) => draft.id !== id));
}

/** Keeps a draft's text from the moment it's sent until `draftDelivered`, and returns its id. */
export function keepUnsentDraft(input: string): string {
  const id = crypto.randomUUID();
  sending.add(id);
  if (input) writeSaved([...readSaved(), { id, input }]);
  return id;
}

/** The draft's message is in its thread, or the send ended another way: its saved copy goes. */
export function draftDelivered(id: string) {
  forget(id);
}

/** Drops every saved draft, at sign-out, so the next account on this browser can't see them. */
export function forgetUnsentDrafts() {
  sending.clear();
  writeSaved([]);
}

/** Puts a draft back into the composer, ahead of anything typed since, keeping only files the chat can read. */
export function restoreIntoComposer(draft: UnsentDraft) {
  chatStoreActions.restoreDraft(draft);
  if (draft.attachments.length === 0) return;
  if (composerSettings) chatStoreActions.retainCompatibleAttachments(composerSettings.getState().model);
  else checkFilesWhenComposerOpens = true;
}

/**
 * Offers a draft back from a toast that stays until it's used or closed. Using it puts the draft
 * back once and closes the toast. Its text stays saved until then, so a reload offers it again.
 */
export function offerDraftBack(draft: UnsentDraft, id: string, reason?: string) {
  sending.delete(id);
  if (offered.has(id)) return;
  offered.add(id);
  if (draft.input && !readSaved().some((saved) => saved.id === id)) {
    writeSaved([...readSaved(), { id, input: draft.input }]);
  }

  toast.error("Your message wasn't sent", {
    id,
    description: reason ? `${reason} Put it back to try again.` : "Put it back to try again.",
    timeout: 0,
    onClose: () => forget(id),
    actionProps: {
      children: "Put draft back",
      onClick: () => {
        if (!offered.has(id)) return;
        forget(id);
        restoreIntoComposer(draft);
        toast.close(id);
      },
    },
  });
}

/** Registers the composer on screen, and offers back any drafts left unsent before a reload. */
export function useComposerUnsentDrafts(settings: ModelSource) {
  useEffect(() => {
    composerSettings = settings;
    if (checkFilesWhenComposerOpens) {
      checkFilesWhenComposerOpens = false;
      chatStoreActions.retainCompatibleAttachments(settings.getState().model);
    }

    // After this commit's effects, so the toaster mounted with the page is listening: a toast
    // added before it subscribes is dropped.
    const offerSaved = setTimeout(() => {
      for (const saved of readSaved()) {
        if (!sending.has(saved.id)) offerDraftBack({ input: saved.input, attachments: [] }, saved.id);
      }
    }, 0);

    return () => {
      clearTimeout(offerSaved);
      if (composerSettings === settings) composerSettings = undefined;
    };
  }, [settings]);
}
