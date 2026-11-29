import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const providerMetadata = v.optional(v.record(v.string(), v.record(v.string(), v.any())));
const state = v.optional(v.union(v.literal("done"), v.literal("streaming")));

export const effort = v.union(
  v.literal("none"),
  v.literal("minimal"),
  v.literal("low"),
  v.literal("medium"),
  v.literal("high"),
  v.literal("xhigh"),
  v.literal("max"),
);

export const status = v.union(
  v.literal("pending"),
  v.literal("streaming"),
  v.literal("complete"),
  v.literal("error"),
);

export const threadShareVisibility = v.union(v.literal("public"), v.literal("private"));
export const threadShareMode = v.union(v.literal("snapshot"), v.literal("live"));

export const AISDKParts = v.array(
  v.union(
    v.object({ type: v.literal("step-start") }),
    v.object({ type: v.literal("text"), text: v.string(), providerMetadata, state }),
    v.object({ type: v.literal("reasoning"), text: v.string(), providerMetadata, state }),
    v.object({
      type: v.literal("file"),
      url: v.string(),
      mediaType: v.string(),
      filename: v.optional(v.string()),
    }),
    v.object({
      type: v.literal("source-url"),
      sourceId: v.string(),
      url: v.string(),
      title: v.optional(v.string()),
      providerMetadata,
    }),
    v.object({
      type: v.literal("source-document"),
      sourceId: v.string(),
      mediaType: v.string(),
      title: v.string(),
      filename: v.optional(v.string()),
      providerMetadata,
    }),
    v.object({
      type: v.literal("dynamic-tool"),
      state: v.literal("input-streaming"),
      toolName: v.string(),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      callProviderMetadata: providerMetadata,
      output: v.optional(v.any()),
      errorText: v.optional(v.string()),
    }),
    v.object({
      type: v.literal("dynamic-tool"),
      state: v.literal("input-available"),
      toolName: v.string(),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      output: v.optional(v.any()),
      errorText: v.optional(v.string()),
      callProviderMetadata: providerMetadata,
    }),
    v.object({
      type: v.literal("dynamic-tool"),
      state: v.literal("approval-requested"),
      toolName: v.string(),
      toolCallId: v.string(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      input: v.any(),
      callProviderMetadata: providerMetadata,
      approval: v.object({
        id: v.string(),
        approved: v.optional(v.boolean()),
        reason: v.optional(v.string()),
      }),
    }),
    v.object({
      type: v.literal("dynamic-tool"),
      state: v.literal("approval-responded"),
      toolName: v.string(),
      toolCallId: v.string(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      input: v.any(),
      callProviderMetadata: providerMetadata,
      approval: v.object({
        id: v.string(),
        approved: v.boolean(),
        reason: v.optional(v.string()),
      }),
    }),
    v.object({
      type: v.literal("dynamic-tool"),
      state: v.literal("output-available"),
      toolName: v.string(),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      output: v.any(),
      errorText: v.optional(v.string()),
      callProviderMetadata: providerMetadata,
      resultProviderMetadata: providerMetadata,
      preliminary: v.optional(v.boolean()),
      approval: v.optional(
        v.object({
          id: v.string(),
          approved: v.literal(true),
          reason: v.optional(v.string()),
        }),
      ),
    }),
    v.object({
      type: v.literal("dynamic-tool"),
      state: v.literal("output-error"),
      toolName: v.string(),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      rawInput: v.optional(v.any()),
      output: v.optional(v.any()),
      errorText: v.string(),
      callProviderMetadata: providerMetadata,
      resultProviderMetadata: providerMetadata,
      approval: v.optional(
        v.object({
          id: v.string(),
          approved: v.literal(true),
          reason: v.optional(v.string()),
        }),
      ),
    }),
    v.object({
      type: v.literal("dynamic-tool"),
      state: v.literal("output-denied"),
      toolName: v.string(),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      callProviderMetadata: providerMetadata,
      approval: v.object({
        id: v.string(),
        approved: v.literal(false),
        reason: v.optional(v.string()),
      }),
    }),
    v.object({
      type: v.string(),
      state: v.literal("input-streaming"),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      callProviderMetadata: providerMetadata,
      output: v.optional(v.any()),
      errorText: v.optional(v.string()),
      approval: v.optional(
        v.object({
          id: v.string(),
          approved: v.optional(v.boolean()),
          reason: v.optional(v.string()),
        }),
      ),
    }),
    v.object({
      type: v.string(),
      state: v.literal("input-available"),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      output: v.optional(v.any()),
      errorText: v.optional(v.string()),
      callProviderMetadata: providerMetadata,
      approval: v.optional(
        v.object({
          id: v.string(),
          approved: v.optional(v.boolean()),
          reason: v.optional(v.string()),
        }),
      ),
    }),
    v.object({
      type: v.string(),
      state: v.literal("approval-requested"),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      callProviderMetadata: providerMetadata,
      approval: v.object({
        id: v.string(),
        approved: v.optional(v.boolean()),
        reason: v.optional(v.string()),
      }),
    }),
    v.object({
      type: v.string(),
      state: v.literal("approval-responded"),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      callProviderMetadata: providerMetadata,
      approval: v.object({
        id: v.string(),
        approved: v.boolean(),
        reason: v.optional(v.string()),
      }),
    }),
    v.object({
      type: v.string(),
      state: v.literal("output-available"),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      output: v.any(),
      errorText: v.optional(v.string()),
      callProviderMetadata: providerMetadata,
      resultProviderMetadata: providerMetadata,
      preliminary: v.optional(v.boolean()),
      approval: v.optional(
        v.object({
          id: v.string(),
          approved: v.literal(true),
          reason: v.optional(v.string()),
        }),
      ),
    }),
    v.object({
      type: v.string(),
      state: v.literal("output-error"),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      rawInput: v.optional(v.any()),
      output: v.optional(v.any()),
      errorText: v.string(),
      callProviderMetadata: providerMetadata,
      resultProviderMetadata: providerMetadata,
      approval: v.optional(
        v.object({
          id: v.string(),
          approved: v.literal(true),
          reason: v.optional(v.string()),
        }),
      ),
    }),
    v.object({
      type: v.string(),
      state: v.literal("output-denied"),
      toolCallId: v.string(),
      input: v.any(),
      title: v.optional(v.string()),
      providerExecuted: v.optional(v.boolean()),
      callProviderMetadata: providerMetadata,
      approval: v.object({
        id: v.string(),
        approved: v.literal(false),
        reason: v.optional(v.string()),
      }),
    }),
  ),
);

export const AISDKModelParams = v.object({
  effort: effort,
  webSearch: v.boolean(),
  profile: v.optional(v.nullable(v.id("profiles"))),
});

export const AISDKMetadata = v.object({
  model: v.object({ request: v.string(), response: v.nullable(v.string()) }),
  finishReason: v.nullable(v.string()),

  usages: v.object({
    inputTokens: v.number(),
    outputTokens: v.number(),
    reasoningTokens: v.number(),
    // Output total includes reasoning; legacy outputTokens remains text-only.
    totalOutputTokens: v.optional(v.number()),
    inputReported: v.optional(v.boolean()),
    outputReported: v.optional(v.boolean()),
  }),

  timeToFirstTokenMs: v.number(),
  durations: v.object({ request: v.number(), reasoning: v.number(), text: v.number() }),

  modelParams: AISDKModelParams,
});

export const themeMode = v.union(v.literal("dark"), v.literal("light"), v.literal("system"));
export const blurMode = v.union(v.literal("messages"), v.literal("backdrop"));

export const userPreferences = v.object({
  name: v.string(),
  globalSystemInstruction: v.string(),

  backgroundImage: v.nullable(v.string()),
  performanceEnabled: v.boolean(),

  appearance: v.optional(
    v.object({
      theme: themeMode,
      accent: v.nullable(v.string()),
      tint: v.number(),
      blurMode: blurMode,
      backdropBlur: v.number(),
    }),
  ),

  fonts: v.object({
    ui: v.string(),
    code: v.string(),
    prompt: v.optional(v.string()),
    uiSize: v.optional(v.number()),
    promptSize: v.optional(v.number()),
    codeSize: v.optional(v.number()),
  }),

  sendPreference: v.union(v.literal("enter"), v.literal("ctrlEnter")),

  notifications: v.object({
    sound: v.boolean(),
    desktop: v.boolean(),
  }),

  code: v.object({
    autoWrap: v.boolean(),
    showFullCode: v.boolean(),
  }),

  confirmations: v.optional(v.object({
    unpin: v.boolean(),
    settle: v.boolean(),
    delete: v.boolean(),
  })),
  textGeneration: v.optional(v.object({
    model: v.string(),
    effort,
  })),

  threads: v.optional(
    v.object({
      autoSettleDays: v.number(),
    }),
  ),

  models: v.object({
    hidden: v.array(v.string()),
    favorite: v.array(v.string()),

    defaultModel: v.string(),
    modelParams: v.object({
      effort: effort,
      webSearch: v.boolean(),
      profile: v.optional(v.nullable(v.id("profiles"))),
    }),
  }),
});

export const CURRENT_MESSAGE_GRAPH_VERSION = 2;
export const MAX_ASSISTANT_VARIANTS_PER_TURN = 10;

export default defineSchema(
  {
    groups: defineTable({
      title: v.string(),
      userId: v.string(),
      // The profile a new chat in this group starts with.
      profileId: v.optional(v.id("profiles")),
    }).index("by_userId", ["userId"]),

    threads: defineTable({
      title: v.string(),
      userId: v.string(),
      updatedAt: v.number(),
      lastViewedAt: v.optional(v.number()),
      pinned: v.boolean(),
      settled: v.optional(v.boolean()),
      branchedFrom: v.optional(v.id("threads")),
      statisticsRecorded: v.optional(v.boolean()),
      messageGraphVersion: v.optional(v.number()),
      // Maintained by the messages trigger in `triggers.ts`; missing until backfilled.
      messageCount: v.optional(v.number()),
      // Files across the thread's messages, kept current like `messageCount`.
      attachmentCount: v.optional(v.number()),
      // Set while a title is being regenerated: the title to put back if it fails, and which request may.
      titleRegeneration: v.optional(v.object({ token: v.string(), previousTitle: v.string() })),
      // Set while the backfill is counting this thread: where to resume, and totals for the messages counted
      // so far, through the message created at `countedThrough`. The trigger corrects the totals when a
      // message already counted changes.
      messageCountBackfill: v.optional(
        v.object({
          cursor: v.string(),
          countedThrough: v.number(),
          messages: v.number(),
          attachments: v.number(),
        }),
      ),

      latestModel: v.string(),
      latestModelParams: AISDKModelParams,

      groupId: v.nullable(v.id("groups")),

      status: status,

      retryAttemptId: v.optional(v.id("retryAttempts")),
    })
      .index("by_userId_updatedAt", ["userId", "updatedAt"])
      .index("by_userId_settled_groupId_updatedAt", ["userId", "settled", "groupId", "updatedAt"])
      .index("by_userId_groupId_pinned_settled_updatedAt", [
        "userId",
        "groupId",
        "pinned",
        "settled",
        "updatedAt",
      ])
      .index("by_userId_pinned_updatedAt", ["userId", "pinned", "updatedAt"])
      .searchIndex("search_title", { searchField: "title", filterFields: ["userId", "pinned"] })
      .searchIndex("search_title_by_userId_settled_groupId", {
        searchField: "title",
        filterFields: ["userId", "settled", "groupId"],
      }),

    retryAttempts: defineTable({
      threadId: v.id("threads"),
      userId: v.string(),
      userMessageId: v.id("messages"),
      assistantMessageId: v.optional(v.id("messages")),
      preparedAssistantMessageId: v.optional(v.id("messages")),

      mode: v.union(v.literal("createVariant"), v.literal("replace")),
      model: v.string(),
      modelParams: AISDKModelParams,
      userMessage: v.optional(
        v.object({
          parts: AISDKParts,
          messageId: v.id("messages"),
          attachments: v.array(v.id("attachments")),
        }),
      ),
      status: v.union(
        v.literal("deleting"),
        v.literal("prepared"),
        v.literal("streaming"),
        v.literal("failed"),
        v.literal("cancelled"),
        v.literal("complete"),
      ),
      error: v.optional(v.string()),
      createdAt: v.number(),
      updatedAt: v.number(),
    })
      .index("by_preparedAssistantMessageId", ["preparedAssistantMessageId"])
      .index("by_threadId", ["threadId"])
      .index("by_userId", ["userId"]),

    threadShares: defineTable({
      threadId: v.id("threads"),
      ownerUserId: v.string(),
      shareId: v.string(),

      visibility: threadShareVisibility,
      mode: threadShareMode,

      allowedEmails: v.array(v.string()),
      snapshotAt: v.optional(v.number()),

      createdAt: v.number(),
      updatedAt: v.number(),
    })
      .index("by_threadId", ["threadId"])
      .index("by_ownerUserId", ["ownerUserId"])
      .index("by_shareId", ["shareId"]),

    attachments: defineTable({
      id: v.string(),
      name: v.string(),
      size: v.number(),
      type: v.union(v.literal("image"), v.literal("pdf")),
      source: v.union(v.literal("assistant"), v.literal("user")),
      mimeType: v.string(),
      path: v.string(),

      userId: v.string(),
      threadId: v.id("threads"),
    })
      .index("by_userId", ["userId"])
      .index("by_userId_threadId", ["userId", "threadId"]),

    messages: defineTable({
      threadId: v.id("threads"),
      userId: v.string(),

      messageId: v.string(),
      error: v.optional(v.string()),

      parts: AISDKParts,
      status: status,

      role: v.union(v.literal("assistant"), v.literal("user")),
      resumableStreamId: v.optional(v.nullable(v.string())),

      metadata: v.optional(AISDKMetadata),
      attachments: v.array(v.id("attachments")),
      statsTrackedAt: v.optional(v.number()),
      statisticsRecorded: v.optional(v.boolean()),
      modelTokensRecorded: v.optional(v.boolean()),

      // Assistant variants are grouped under the user turn they answer.
      // User turns can point to the currently selected assistant variant.
      parentUserMessageId: v.optional(v.id("messages")),
      activeAssistantMessageId: v.optional(v.id("messages")),
      variantIndex: v.optional(v.number()),
      messageGraphVersion: v.optional(v.number()),
      messageGraphIssue: v.optional(
        v.union(v.literal("invalidParent"), v.literal("ambiguousParent"), v.literal("variantLimit")),
      ),

      createdAt: v.number(),
      updatedAt: v.number(),
    })
      .index("by_userId_threadId", ["userId", "threadId"])
      .index("by_userId_threadId_role", ["userId", "threadId", "role"])
      .index("by_userId_threadId_role_createdAt", ["userId", "threadId", "role", "createdAt"])
      .index("by_userId_createdAt", ["userId", "createdAt"])
      .index("by_threadId", ["threadId"])
      .index("by_threadId_activeAssistantMessageId", ["threadId", "activeAssistantMessageId"])
      .index("by_threadId_messageGraphVersion", ["threadId", "messageGraphVersion"])
      .index("by_threadId_parentUserMessageId", ["threadId", "parentUserMessageId"])
      .index("by_messageId", ["messageId"]),

    profiles: defineTable({
      userId: v.string(),
      name: v.string(),
      systemPrompt: v.string(),
      imageKey: v.optional(v.string()),

      createdAt: v.number(),
      updatedAt: v.number(),
    })
      .index("by_userId", ["userId"])
      .index("by_userId_updatedAt", ["userId", "updatedAt"])
      .index("by_userId_createdAt", ["userId", "createdAt"])
      .searchIndex("search_name", { searchField: "name", filterFields: ["userId"] }),

    users: defineTable({
      userId: v.string(),
      statisticsHistoryReady: v.optional(v.boolean()),

      username: v.nullable(v.string()),
      emailAddress: v.nullable(v.string()),
      imageUrl: v.nullable(v.string()),

      createdAt: v.optional(v.number()),
      updatedAt: v.optional(v.number()),

      preferences: userPreferences,
    }).index("by_userId", ["userId"]),

    usages: defineTable({
      userId: v.string(),
      used: v.number(),
      base: v.number(),
      resetType: v.optional(v.union(v.literal("monthly"), v.literal("daily"))),
    }).index("by_userId", ["userId"]),

    monthlyStatistics: defineTable({
      userId: v.string(),
      month: v.string(),
      threadsCount: v.number(),
      userMessagesCount: v.number(),
      assistantMessagesCount: v.number(),
      inputTokens: v.number(),
      outputTokens: v.number(),
      reasoningTokens: v.number(),
      unreportedInputCount: v.number(),
      unreportedOutputCount: v.number(),
      legacyResponsesCount: v.number(),
      modelCounts: v.record(v.string(), v.number()),
      modelTokenCounts: v.optional(v.record(v.string(), v.number())),
      profileCounts: v.record(v.string(), v.number()),
    }).index("by_userId_month", ["userId", "month"]),

    user_stats: defineTable({
      userId: v.string(),

      threadsCount: v.number(),
      userMessagesCount: v.number(),
      assistantMessagesCount: v.number(),

      inputTokens: v.number(),
      outputTokens: v.number(),
      reasoningTokens: v.number(),

      activityCounts: v.record(v.string(), v.number()),
      modelRequestCounts: v.record(v.string(), v.number()),
      aiProfileRequestCounts: v.record(v.string(), v.number()),

      lastUpdatedAt: v.number(),
    }).index("by_userId", ["userId"]),
  },
  { schemaValidation: false },
);
