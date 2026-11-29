import { useEffect } from "react";
import { z } from "zod/v4";

import { toast } from "@/components/ui/toast";
import { chatStoreActions } from "@/lib/store/chat-store";
import type { UserAttachment } from "@/lib/types";

export type UnsentDraft = { input: string; attachments: UserAttachment[] };
const savedDraftsSchema = z.array(z.object({ id: z.string(), input: z.string() }));
type SavedDraft = z.infer<typeof savedDraftsSchema>[number];

// Drafts offered back from a toast, kept so a reload doesn't lose them. Only the text is saved:
// files can't be stored, the same as for a draft left in the composer.
const STORAGE_KEY = "unsent-drafts";

// The model of the chat whose composer is on screen, so a draft put back after moving to another
// chat keeps only the files that chat can read. Off a chat (in Settings) the check waits until one opens.
type ModelSource = { getState: () => { model: string } };
let composerSettings: ModelSource | undefined;
let checkFilesWhenComposerOpens = false;

// Drafts with a toast on screen, so opening a composer doesn't offer them a second time.
const offered = new Set<string>();

function readSaved(): SavedDraft[] {
  try {
    const parsed = savedDraftsSchema.safeParse(JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function writeSaved(drafts: SavedDraft[]) {
  try {
    if (drafts.length > 0) globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(drafts));
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be blocked. The toast still holds the draft until it's closed.
  }
}

function forget(id: string) {
  offered.delete(id);
  writeSaved(readSaved().filter((draft) => draft.id !== id));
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
 * back once and closes the toast. The text is saved, so after a reload it's offered again.
 */
export function offerDraftBack(draft: UnsentDraft, id: string = crypto.randomUUID()) {
  if (offered.has(id)) return;
  offered.add(id);
  if (draft.input && !readSaved().some((saved) => saved.id === id)) {
    writeSaved([...readSaved(), { id, input: draft.input }]);
  }

  toast.error("Couldn't load your profiles", {
    id,
    description: "Your message wasn't sent. Put it back to try again.",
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

/** Registers the composer on screen, and offers back any drafts saved before a reload. */
export function useComposerUnsentDrafts(settings: ModelSource) {
  useEffect(() => {
    composerSettings = settings;
    if (checkFilesWhenComposerOpens) {
      checkFilesWhenComposerOpens = false;
      chatStoreActions.retainCompatibleAttachments(settings.getState().model);
    }
    for (const saved of readSaved()) offerDraftBack({ input: saved.input, attachments: [] }, saved.id);

    return () => {
      if (composerSettings === settings) composerSettings = undefined;
    };
  }, [settings]);
}
