import type { Doc, Id } from "@ai-chat/backend/convex/_generated/dataModel";

import type { Token } from "@ui-sdk/react/token-input";
import { v4 as uuidv4 } from "uuid";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { z } from "zod/v4";

import {
  EDIT_COMPOSER_ID,
  FILE_TOKEN_TYPE,
  hasComposerChip,
  insertUploadChips,
  MAIN_COMPOSER_ID,
  nameComposerChips,
  removeComposerChips,
  renameUploadChips,
  UPLOAD_TOKEN_TYPE,
  withoutUploadChips,
} from "../chat/composer-tokens";
import { tryGetModelData } from "../chat/models";
import type { ReasoningEffort, RemoveAllExceptFunctions, UserAttachment } from "../types";

export type EditMessage = {
  _id: Id<"messages">;
  input: string;

  model: string;
  currentAttachments: Doc<"attachments">[];
  keptAttachmentIds: Array<Id<"attachments">>;
  attachments: UserAttachment[];
  modelParams: { effort?: ReasoningEffort; webSearch?: boolean };
};

export type ChatStore = {
  input: string;
  setInput: (content: string) => void;

  editMessage: EditMessage | null;
  setEditMessage: (message: EditMessage | null) => void;
  updateEditMessage: (message: Partial<EditMessage>) => void;
  addEditAttachments: (attachments: UserAttachment[]) => void;
  removeEditAttachment: (id: string) => void;
  removeEditExistingAttachment: (id: Id<"attachments">) => void;
  /**
   * Gives the files added in the edit of message `messageId` new tray ids, and their chips with
   * them, after an upload of them was deleted. A file's tray id names where it's uploaded to, and a
   * deleted upload is removed from storage later, so a retry uploading to the same place could lose
   * its file to that removal.
   */
  renewEditAttachmentIds: (messageId: Id<"messages">) => void;
  /** Takes the files of chips removed from the edit box out of the edit's tray. */
  removeEditChipAttachments: (chips: ReadonlyArray<Token>) => void;

  attachments: UserAttachment[];
  addAttachments: (attachments: UserAttachment[]) => void;
  removeAttachment: (id: string) => void;
  /** Takes the files of chips removed from the composer out of the tray. */
  removeChipAttachments: (chips: ReadonlyArray<Token>) => void;
  clearAttachments: () => void;
  retainCompatibleAttachments: (modelId: string) => void;
  retainCompatibleEditAttachments: (modelId: string) => void;

  resetInput: () => void;
  /** Puts back a draft that couldn't be sent, ahead of anything typed since, so neither is lost. */
  restoreDraft: (draft: { input: string; attachments: UserAttachment[] }) => void;

  textareaHeight: number;
  setTextareaHeight: (height: number) => void;

  isDragOver: boolean;
  setIsDragOver: (isDragOver: boolean) => void;
};

// Above the store: with localStorage, `persist` restores the draft while the store is being created.
const persistedDraftSchema = z.object({ input: z.string() });

export const useChatStore = create<ChatStore>()(
  persist(
    (set, get) => ({
      input: "",
      setInput: (content) => set({ input: content }),

      editMessage: null,
      setEditMessage: (message) => set({ editMessage: message }),
      updateEditMessage: (message) => {
        const { editMessage } = get();
        if (!editMessage) return;

        set({ editMessage: { ...editMessage, ...message } });
      },
      addEditAttachments: (attachments) => {
        const { editMessage } = get();
        if (!editMessage) return;

        const added = withoutKnown(editMessage.attachments, attachments);
        set({ editMessage: { ...editMessage, attachments: [...editMessage.attachments, ...added] } });
        insertUploadChips(EDIT_COMPOSER_ID, added);
      },
      removeEditAttachment: (id) => {
        const { editMessage } = get();
        if (!editMessage) return;

        set({
          editMessage: {
            ...editMessage,
            attachments: editMessage.attachments.filter((a) => a.id !== id),
          },
        });
        removeComposerChips(EDIT_COMPOSER_ID, UPLOAD_TOKEN_TYPE, [id]);
      },
      renewEditAttachmentIds: (messageId) => {
        const { editMessage } = get();
        if (!editMessage || editMessage._id !== messageId || editMessage.attachments.length === 0) return;

        const idByUploadId = new Map(editMessage.attachments.map((attachment) => [attachment.id, uuidv4()]));
        set({
          editMessage: {
            ...editMessage,
            input: renameUploadChips(editMessage.input, idByUploadId),
            attachments: editMessage.attachments.map((attachment) => ({
              id: idByUploadId.get(attachment.id) ?? attachment.id,
              file: attachment.file,
              type: attachment.type,
            })),
          },
        });
      },
      removeEditExistingAttachment: (id) => {
        const { editMessage } = get();
        if (!editMessage) return;

        set({
          editMessage: {
            ...editMessage,
            keptAttachmentIds: editMessage.keptAttachmentIds.filter((a) => a !== id),
          },
        });
        removeComposerChips(EDIT_COMPOSER_ID, FILE_TOKEN_TYPE, [id]);
      },

      removeEditChipAttachments: (chips) => {
        const { editMessage, removeEditAttachment, removeEditExistingAttachment } = get();
        if (!editMessage) return;

        for (const chip of chips) {
          // The file stays while another chip of it, such as a pasted copy, is still in the composer.
          if (hasComposerChip(EDIT_COMPOSER_ID, chip.type, chip.value)) continue;
          if (chip.type === UPLOAD_TOKEN_TYPE) removeEditAttachment(chip.value);

          const kept = editMessage.keptAttachmentIds.find((id) => id === chip.value);
          if (chip.type === FILE_TOKEN_TYPE && kept) removeEditExistingAttachment(kept);
        }
      },

      attachments: [],
      addAttachments: (attachments) => {
        const added = withoutKnown(get().attachments, attachments);
        set((state) => ({ attachments: [...state.attachments, ...added] }));
        insertUploadChips(MAIN_COMPOSER_ID, added);
      },
      removeAttachment: (id) => {
        set((state) => ({ attachments: state.attachments.filter((a) => a.id !== id) }));
        removeComposerChips(MAIN_COMPOSER_ID, UPLOAD_TOKEN_TYPE, [id]);
      },
      removeChipAttachments: (chips) => {
        for (const chip of chips) {
          // The file stays while another chip of it, such as a pasted copy, is still in the composer.
          if (chip.type !== UPLOAD_TOKEN_TYPE || hasComposerChip(MAIN_COMPOSER_ID, chip.type, chip.value))
            continue;
          get().removeAttachment(chip.value);
        }
      },
      clearAttachments: () => set({ attachments: [] }),
      retainCompatibleAttachments: (modelId) => {
        const model = tryGetModelData(modelId);
        const { attachments } = get();
        const kept = model
          ? attachments.filter((attachment) => model.modalities.input.includes(attachment.type))
          : [];
        if (kept.length === attachments.length) return;

        set({ attachments: kept });
        nameComposerChips(
          MAIN_COMPOSER_ID,
          droppedIds(attachments, kept).map((value) => ({ type: UPLOAD_TOKEN_TYPE, value })),
        );
      },
      retainCompatibleEditAttachments: (modelId) => {
        const editMessage = get().editMessage;
        if (!editMessage) return;

        const model = tryGetModelData(modelId);
        const attachments = model
          ? editMessage.attachments.filter((attachment) => model.modalities.input.includes(attachment.type))
          : [];
        const keptAttachmentIds = model
          ? editMessage.keptAttachmentIds.filter((attachmentId) => {
              const attachment = editMessage.currentAttachments.find(
                (candidate) => candidate._id === attachmentId,
              );
              return attachment ? model.modalities.input.includes(attachment.type) : false;
            })
          : [];

        set({ editMessage: { ...editMessage, attachments, keptAttachmentIds } });
        // One step, so a single undo brings back every chip the switch turned into a name.
        nameComposerChips(EDIT_COMPOSER_ID, [
          ...droppedIds(editMessage.attachments, attachments).map((value) => ({
            type: UPLOAD_TOKEN_TYPE,
            value,
          })),
          ...editMessage.keptAttachmentIds
            .filter((id) => !keptAttachmentIds.includes(id))
            .map((value) => ({ type: FILE_TOKEN_TYPE, value })),
        ]);
      },

      resetInput: () => set({ input: "", attachments: [] }),
      restoreDraft: (draft) =>
        set((state) => ({
          input: state.input ? `${draft.input}\n\n${state.input}` : draft.input,
          attachments: [...draft.attachments, ...state.attachments.filter((a) => !draft.attachments.includes(a))],
        })),

      // Default: 147px + 8px (positon bottom) + 16px (padding above)
      textareaHeight: 147 + 8 + 16,
      setTextareaHeight: (height) => set({ textareaHeight: Math.max(height, 147) + 8 + 16 }),

      isDragOver: false,
      setIsDragOver: (isDragOver) => set({ isDragOver }),
    }),
    {
      name: "local-chat-store",
      storage: createJSONStorage(() => localStorage),

      partialize: (state) => ({ input: state.input }),
      // The tray isn't saved, so a restored draft's chips of added files can only be their names.
      merge: (persisted, current) => {
        const draft = persistedDraftSchema.safeParse(persisted);
        return draft.success ? { ...current, input: withoutUploadChips(draft.data.input) } : current;
      },
    },
  ),
);

/** The files in `incoming` that aren't in `current` yet. */
function withoutKnown(current: ReadonlyArray<UserAttachment>, incoming: ReadonlyArray<UserAttachment>) {
  const ids = new Set(current.map((attachment) => attachment.id));
  return incoming.filter((attachment) => {
    if (ids.has(attachment.id)) return false;
    ids.add(attachment.id);
    return true;
  });
}

function droppedIds(before: ReadonlyArray<UserAttachment>, after: ReadonlyArray<UserAttachment>): string[] {
  const kept = new Set(after.map((attachment) => attachment.id));
  return before.flatMap((attachment) => (kept.has(attachment.id) ? [] : [attachment.id]));
}

export const chatStoreActions: RemoveAllExceptFunctions<ChatStore> = useChatStore.getInitialState();
