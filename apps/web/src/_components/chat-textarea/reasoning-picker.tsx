import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";

import { useDebouncedCallback } from "@tanstack/react-pacer";
import { useParams } from "@tanstack/react-router";
import { BrainIcon, ChevronDownIcon } from "lucide-react";
import { useShallow } from "zustand/shallow";

import { useConfigStore, useConfigStoreApi, useConfigStoreState } from "../provider/config-provider";
import { Button, buttonVariants } from "../ui/button";
import { Popover, PopoverArrow, PopoverContent, PopoverTrigger } from "../ui/popover";

import { getDefaultReasoning, getReasoningOptions, tryGetModelData } from "@/lib/chat/models";
import { useSyncThreadModelConfig } from "@/lib/chat/server-function/sync-thread-model-config";
import type { ReasoningEffort } from "@/lib/types";
import { cn, fromUUID } from "@/lib/utils";

import { composerControlClassName } from "./composer-control";
import { REASONING_OPTIONS } from "./reasoning-options";

const EFFORT_SYNC_DEBOUNCE_MS = 1_000;

type ReasoningPickerProps = {
  value: ReasoningEffort;
  model: string;
  onChange?: (effort: ReasoningEffort) => void;
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
};

export function ChatReasoningPicker() {
  const config = useConfigStore(
    useShallow((state) => ({ effort: state.modelParams.effort, model: state.model })),
  );
  return <ReasoningPickerBase value={config.effort} model={config.model} />;
}

export function ReasoningPicker(props: ReasoningPickerProps) {
  return <ReasoningPickerBase {...props} />;
}

type ReasoningPickerBaseInnerProps = ReasoningPickerProps & {
  modelData: NonNullable<ReturnType<typeof tryGetModelData>>;
};

export function ReasoningPickerBase(props: ReasoningPickerProps) {
  const modelData = tryGetModelData(props.model);
  if (!modelData) return null;

  return <ReasoningPickerBaseInner {...props} modelData={modelData} />;
}

function ReasoningPickerBaseInner({ modelData, ...props }: ReasoningPickerBaseInnerProps) {
  const configStore = useConfigStoreState();
  const configStoreApi = useConfigStoreApi();
  const params = useParams({ from: "/_chat/threads/$threadId", shouldThrow: false });
  const { syncThreadModelConfig } = useSyncThreadModelConfig();

  // The thread, its config store and the chosen effort are captured when the effort changes, so
  // a sync that lands after switching threads still updates the thread it was chosen in, and a
  // server refresh during the wait cannot replace the chosen effort. The other settings are read
  // from that store when the sync runs, so later web search or profile changes are kept. Switching
  // models drops the pending sync: the model selector already saves the new model with the effort.
  // Unmounting (leaving the thread or chat) sends a pending sync at once.
  const syncEffort = useDebouncedCallback(
    (pending: {
      threadId: Id<"threads">;
      store: typeof configStoreApi;
      model: string;
      effort: ReasoningEffort;
    }) => {
      const { model, modelParams } = pending.store.getState();
      if (model !== pending.model) return;

      void syncThreadModelConfig({
        threadId: pending.threadId,
        store: pending.store,
        model,
        modelParams: { ...modelParams, effort: pending.effort },
      });
    },
    { wait: EFFORT_SYNC_DEBOUNCE_MS, onUnmount: (debouncer) => debouncer.flush() },
  );

  const validOptions = getReasoningOptions(modelData);

  function handleChange(effort: ReasoningEffort) {
    if (props.onChange) {
      props.onChange(effort);
      return;
    }

    configStore.setModelParams({ effort });

    const threadId = fromUUID<Id<"threads">>(params?.threadId);
    if (threadId) syncEffort({ threadId, store: configStoreApi, model: props.model, effort });
  }

  if (validOptions.length === 0) return null;
  const value = validOptions.includes(props.value) ? props.value : getDefaultReasoning(modelData);

  return (
    <Popover>
      <PopoverTrigger
        disabled={props.disabled}
        aria-label={props.ariaLabel ?? "Reasoning effort"}
        className={cn(
          buttonVariants({ variant: "ghost" }),
          composerControlClassName,
          "flex cursor-pointer items-center justify-between capitalize",
          props.className,
        )}
      >
        <BrainIcon aria-hidden="true" />
        {REASONING_OPTIONS[value].label}
        <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-60" />
      </PopoverTrigger>

      <PopoverContent
        className="w-max rounded-md bg-card p-1 text-card-foreground"
        includeArrow={false}
        sideOffset={8}
      >
        <PopoverArrow className="fill-card" />

        <div className="flex flex-col gap-1">
          <p className="px-2 py-1.5 text-sm text-muted-foreground">Reasoning</p>

          {validOptions.map((key) => {
            const { label } = REASONING_OPTIONS[key];
            return (
              <Button
                key={`reasoning-picker-${key}`}
                variant="ghost"
                size="default"
                className="w-full cursor-pointer justify-start"
                onClick={() => handleChange(key)}
              >
                {label}
              </Button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
