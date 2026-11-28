import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";

import { useParams } from "@tanstack/react-router";
import { useShallow } from "zustand/shallow";

import { useConfigStore } from "@/components/provider/config-provider";

import { syncThreadModelConfig } from "@/lib/trpc/client";
import type { ReasoningEffort } from "@/lib/types";
import { fromUUID, tryCatch } from "@/lib/utils";

type SyncThreadModelConfigOptions = {
  threadId?: Id<"threads">;
  model?: string;
  modelParams?: Partial<{
    webSearch: boolean;
    effort: ReasoningEffort;
    profile?: Id<"profiles"> | null;
  }>;
};

export function useSyncThreadModelConfig() {
  const params = useParams({ from: "/_chat/threads/$threadId", shouldThrow: false });

  const { model, modelParams, profileIsDefault } = useConfigStore(
    useShallow((state) => ({
      model: state.model,
      modelParams: state.modelParams,
      profileIsDefault: state.profileIsDefault,
    })),
  );

  async function syncThreadModelConfigWrapper(options: SyncThreadModelConfigOptions = {}) {
    const resolvedThreadId = options.threadId ?? fromUUID<Id<"threads">>(params?.threadId);
    if (!resolvedThreadId) return;
    const nextModel = options.model ?? model;

    const nextModelParams = {
      ...modelParams,
      ...options.modelParams,
      // A group default this thread never saved stays unsaved, so the thread keeps following it.
      profile:
        options.modelParams?.profile === undefined
          ? profileIsDefault
            ? undefined
            : modelParams.profile
          : options.modelParams.profile,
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
