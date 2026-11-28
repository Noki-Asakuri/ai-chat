import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";

import { useParams } from "@tanstack/react-router";
import { useShallow } from "zustand/shallow";

import { useConfigStore, useConfigStoreApi } from "@/components/provider/config-provider";

import type { createConfigStore } from "@/lib/store/config-store";
import { syncThreadModelConfig } from "@/lib/trpc/client";
import type { ReasoningEffort } from "@/lib/types";
import { fromUUID, tryCatch } from "@/lib/utils";

type ConfigStoreApi = ReturnType<typeof createConfigStore>;

type SyncThreadModelConfigOptions = {
  threadId?: Id<"threads">;
  /** The chat's config store, when the sync runs after the chat may have changed. */
  store?: ConfigStoreApi;
  model?: string;
  modelParams?: Partial<{
    webSearch: boolean;
    effort: ReasoningEffort;
    profile?: Id<"profiles"> | null;
  }>;
};

export function useSyncThreadModelConfig() {
  const params = useParams({ from: "/_chat/threads/$threadId", shouldThrow: false });

  const configStoreApi = useConfigStoreApi();
  const { model, modelParams } = useConfigStore(
    useShallow((state) => ({
      model: state.model,
      modelParams: state.modelParams,
    })),
  );

  async function syncThreadModelConfigWrapper(options: SyncThreadModelConfigOptions = {}) {
    const resolvedThreadId = options.threadId ?? fromUUID<Id<"threads">>(params?.threadId);
    if (!resolvedThreadId) return;
    const nextModel = options.model ?? model;

    const chosenProfile =
      options.modelParams?.profile === undefined ? modelParams.profile : options.modelParams.profile;
    // Read when the sync runs, whatever the caller passed: a group default this thread never saved
    // (or one still loading) is left out, so the thread keeps following its group.
    const profileSaved = (options.store ?? configStoreApi).getState().profileSaved;
    const nextModelParams = {
      ...modelParams,
      ...options.modelParams,
      profile: profileSaved ? chosenProfile : undefined,
    };

    const [, error] = await tryCatch(
      syncThreadModelConfig({
        threadId: resolvedThreadId,
        model: nextModel,
        modelParams: nextModelParams,
      }),
    );

    if (error) {
      console.error("[Chat] Failed to sync model config", error);
    }
  }

  return { syncThreadModelConfig: syncThreadModelConfigWrapper };
}
