import type { ModelData, ModelIdKey } from "..";

export const openai = {
  "openai/gpt-4.1": {
    display: { name: "GPT 4.1" },
    id: "openai/gpt-4.1",
    provider: "openai",
    runtime: { api: "chat" },
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: { toolCalling: true },
  },

  "openai/chatgpt-4o": {
    display: { name: "ChatGPT 4o" },
    id: "openai/chatgpt-4o",
    provider: "openai",
    runtime: { api: "chat", modelId: "chatgpt-4o-latest" },
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {},
    deprecation: {
      message: "ChatGPT 4o is deprecated by OpenAI. Please switch to GPT 5.6 Sol.",
      replacementModelId: "openai/gpt-5.6-sol",
    },
  },
  "openai/gpt-4o": {
    display: { name: "GPT 4o" },
    id: "openai/gpt-4o",
    provider: "openai",
    runtime: { api: "chat" },
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {},
  },

  "openai/o3": {
    display: { name: "o3" },
    id: "openai/o3",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },

  "openai/o3-mini": {
    display: { name: "o3 Mini" },
    id: "openai/o3-mini",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
    deprecation: {
      message: "o3 Mini is deprecated by OpenAI. Please switch to GPT 5.6 Sol.",
      replacementModelId: "openai/gpt-5.6-sol",
    },
  },
  "openai/o4-mini": {
    display: { name: "o4 Mini" },
    id: "openai/o4-mini",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
    deprecation: {
      message: "o4 Mini is deprecated by OpenAI. Please switch to GPT 5.6 Terra.",
      replacementModelId: "openai/gpt-5.6-terra",
    },
  },

  "openai/gpt-5": {
    display: { name: "GPT 5" },
    id: "openai/gpt-5",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      imageGeneration: true,
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },
  "openai/gpt-5-mini": {
    display: { name: "GPT 5 Mini" },
    id: "openai/gpt-5-mini",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      imageGeneration: true,
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },
  "openai/gpt-5-nano": {
    display: { name: "GPT 5 Nano" },
    id: "openai/gpt-5-nano",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },
  "openai/gpt-5-chat": {
    display: { name: "GPT 5 Chat" },
    id: "openai/gpt-5-chat",
    altModelIds: ["openai/gpt-5-chat-latest"],
    provider: "openai",
    runtime: { modelId: "gpt-5-chat-latest" },
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
    },
    deprecation: {
      message: "GPT 5 Chat is deprecated by OpenAI. Please switch to GPT 5.6 Sol.",
      replacementModelId: "openai/gpt-5.6-sol",
    },
  },
  "openai/gpt-5-codex": {
    display: { name: "GPT 5 Codex" },
    id: "openai/gpt-5-codex",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
    deprecation: {
      message: "GPT 5 Codex is deprecated by OpenAI. Please switch to GPT 5.6 Sol.",
      replacementModelId: "openai/gpt-5.6-sol",
    },
  },
  "openai/gpt-5-pro": {
    display: { name: "GPT 5 Pro" },
    id: "openai/gpt-5-pro",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },

  "openai/gpt-5.1": {
    display: { name: "GPT 5.1" },
    id: "openai/gpt-5.1",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },

  "openai/gpt-5.1-chat": {
    display: { name: "GPT 5.1 Chat" },
    id: "openai/gpt-5.1-chat",
    provider: "openai",
    runtime: { modelId: "gpt-5.1-chat-latest" },
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
    },
    deprecation: {
      message: "GPT 5.1 Chat is deprecated by OpenAI. Please switch to GPT 5.6 Sol.",
      replacementModelId: "openai/gpt-5.6-sol",
    },
  },

  "openai/gpt-5.1-codex": {
    display: { name: "GPT 5.1 Codex" },
    id: "openai/gpt-5.1-codex",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
    deprecation: {
      message: "GPT 5.1 Codex is deprecated by OpenAI. Please switch to GPT 5.6 Sol.",
      replacementModelId: "openai/gpt-5.6-sol",
    },
  },

  "openai/gpt-5.1-codex-mini": {
    display: { name: "GPT 5.1 Codex Mini" },
    id: "openai/gpt-5.1-codex-mini",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
    deprecation: {
      message: "GPT 5.1 Codex Mini is deprecated by OpenAI. Please switch to GPT 5.6 Terra.",
      replacementModelId: "openai/gpt-5.6-terra",
    },
  },

  "openai/gpt-5.2": {
    display: { name: "GPT 5.2" },
    id: "openai/gpt-5.2",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },
  "openai/gpt-5.2-chat": {
    display: { name: "GPT 5.2 Chat" },
    id: "openai/gpt-5.2-chat",
    provider: "openai",
    runtime: { modelId: "gpt-5.2-chat-latest" },
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
    },
    deprecation: {
      message: "GPT 5.2 Chat is deprecated by OpenAI. Please switch to GPT 5.6 Sol.",
      replacementModelId: "openai/gpt-5.6-sol",
    },
  },
  "openai/gpt-5.2-pro": {
    display: { name: "GPT 5.2 Pro" },
    id: "openai/gpt-5.2-pro",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },
  "openai/gpt-5.2-codex": {
    display: { name: "GPT 5.2 Codex" },
    id: "openai/gpt-5.2-codex",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
    deprecation: {
      message: "GPT 5.2 Codex is deprecated by OpenAI. Please switch to GPT 5.6 Sol.",
      replacementModelId: "openai/gpt-5.6-sol",
    },
  },

  "openai/gpt-5.3-chat": {
    display: { name: "GPT 5.3 Chat" },
    id: "openai/gpt-5.3-chat",
    provider: "openai",
    runtime: { modelId: "gpt-5.3-chat-latest" },
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
    },
    deprecation: {
      message: "GPT 5.3 Chat is deprecated by OpenAI. Please switch to GPT 5.6 Sol.",
      replacementModelId: "openai/gpt-5.6-sol",
    },
  },
  "openai/gpt-5.3-codex": {
    display: { name: "GPT 5.3 Codex" },
    id: "openai/gpt-5.3-codex",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },

  "openai/gpt-5.4": {
    display: { name: "GPT 5.4" },
    id: "openai/gpt-5.4",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },
  "openai/gpt-5.4-pro": {
    display: { name: "GPT 5.4 Pro" },
    id: "openai/gpt-5.4-pro",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },
  "openai/gpt-5.4-mini": {
    display: { name: "GPT 5.4 Mini" },
    id: "openai/gpt-5.4-mini",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },
  "openai/gpt-5.4-nano": {
    display: { name: "GPT 5.4 Nano" },
    id: "openai/gpt-5.4-nano",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },

  "openai/gpt-5.5": {
    display: { name: "GPT 5.5" },
    id: "openai/gpt-5.5",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },
  "openai/gpt-5.5-pro": {
    display: { name: "GPT 5.5 Pro" },
    id: "openai/gpt-5.5-pro",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: { type: "selectable", defaultLevel: "medium", levels: ["low", "medium", "high"] },
    },
  },

  "openai/gpt-5.6-sol": {
    display: { name: "GPT 5.6 Sol" },
    id: "openai/gpt-5.6-sol",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["none", "low", "medium", "high", "xhigh", "max"],
      },
    },
  },
  "openai/gpt-5.6-terra": {
    display: { name: "GPT 5.6 Terra" },
    id: "openai/gpt-5.6-terra",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["none", "low", "medium", "high", "xhigh", "max"],
      },
    },
  },
  "openai/gpt-5.6-luna": {
    display: { name: "GPT 5.6 Luna" },
    id: "openai/gpt-5.6-luna",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["none", "low", "medium", "high", "xhigh", "max"],
      },
    },
  },

  "openai/gpt-6-astra": {
    addedAt: "2026-09-06",
    display: { name: "GPT 6 Astra" },
    id: "openai/gpt-6-astra",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      imageGeneration: true,
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["low", "medium", "high", "xhigh", "max"],
      },
    },
  },

  "openai/gpt-6-sol": {
    addedAt: "2026-09-22",
    display: { name: "GPT 6 Sol" },
    id: "openai/gpt-6-sol",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      imageGeneration: true,
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["none", "low", "medium", "high", "xhigh", "max"],
      },
    },
  },
  "openai/gpt-6-luna": {
    addedAt: "2026-09-22",
    display: { name: "GPT 6 Luna" },
    id: "openai/gpt-6-luna",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      imageGeneration: true,
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["none", "low", "medium", "high", "xhigh", "max"],
      },
    },
  },

  "openai/gpt-6.1-sol": {
    addedAt: "2026-09-29",
    display: { name: "GPT 6.1 Sol" },
    id: "openai/gpt-6.1-sol",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      imageGeneration: true,
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["low", "medium", "high", "xhigh", "max"],
      },
    },
  },
  "openai/gpt-6.1-terra": {
    addedAt: "2026-10-26",
    display: { name: "GPT 6.1 Terra" },
    id: "openai/gpt-6.1-terra",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      imageGeneration: true,
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["none", "low", "medium", "high", "xhigh", "max"],
      },
    },
  },

  "openai/gpt-6.2-astra": {
    addedAt: "2026-11-17",
    display: { name: "GPT 6.2 Astra" },
    id: "openai/gpt-6.2-astra",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      imageGeneration: true,
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["low", "medium", "high", "xhigh", "max"],
      },
    },
  },
  "openai/gpt-6.2-sol": {
    addedAt: "2026-11-17",
    display: { name: "GPT 6.2 Sol" },
    id: "openai/gpt-6.2-sol",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      imageGeneration: true,
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["low", "medium", "high", "xhigh", "max"],
      },
    },
  },

  "openai/gpt-6.3-astra": {
    addedAt: "2026-12-11",
    display: { name: "GPT 6.3 Astra" },
    id: "openai/gpt-6.3-astra",
    provider: "openai",
    modalities: { input: ["image", "pdf", "text"], output: ["text"] },
    capabilities: {
      imageGeneration: true,
      toolCalling: true,
      reasoning: {
        type: "selectable",
        defaultLevel: "medium",
        levels: ["low", "medium", "high", "xhigh", "max"],
      },
    },
  },
} satisfies Record<ModelIdKey, ModelData>;
