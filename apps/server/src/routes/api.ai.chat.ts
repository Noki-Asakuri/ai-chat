import { api } from "@ai-chat/backend/convex/_generated/api";

import { APICallError, createUIMessageStreamResponse, toUIMessageStream } from "ai";
import { Hono } from "hono";
import type { JSONValue } from "hono/utils/types";

import { authenticate } from "@/middlewares/workos-authenticate";

import { generateNewThreadTitleAndSave } from "@/libs/ai/actions/generate-thread-title";
import { finalizeStreamParts } from "@/libs/ai/actions/finalize-stream-parts";
import { createReservedUsageRefunder } from "@/libs/ai/actions/refund-reserved-usage";

import { buildChatAgent } from "@/libs/ai/agents";
import { buildSystemPrompts } from "@/libs/ai/agents/build-system-prompt";
import { createMessageMetadataHandler } from "@/libs/ai/agents/handle-metadata";
import { batchMessageStream } from "@/libs/ai/batch-message-stream";
import { getStreamResponseHeaders } from "@/libs/ai/headers";
import { consumeUserPoints } from "@/libs/ai/limits";
import type { ChatMetadata } from "@/libs/ai/types";

import { validateRequestBody } from "@/libs/ai/validation";
import { getValidationErrorResponse } from "@/libs/ai/validation/request";

import { logger } from "@/libs/axiom";
import { createServerConvexClient } from "@/libs/convex";
import { redisStreamClient, StreamNotFoundError } from "@/libs/redis/stream-client";
import { handleUploadFileAttachment } from "@/libs/ai/actions/upload-file-attachments";

export const chatRouter = new Hono().basePath("/api/ai");
chatRouter.use("*", authenticate);

chatRouter.post("/chat/abort", async function (ctx) {
  const { streamId } = ctx.req.query();
  const auth = ctx.get("auth");

  if (!streamId) {
    logger.error("[Chat Error]: Missing streamId!", { streamId });
    return Response.json({ error: { message: "Error: Missing streamId!" } }, { status: 400 });
  }

  const streamResult = await redisStreamClient.cancelStreamForUser({
    requestId: streamId,
    userId: auth.userId,
  });

  if (streamResult.isErr()) {
    if (StreamNotFoundError.is(streamResult.error)) {
      logger.error("[Chat Error]: Stream not found!", { userId: auth.userId, streamId });
      return Response.json({ error: { message: "Error: Stream not found!" } }, { status: 404 });
    }

    logger.error("[Chat Error]: Failed to resume chat streaming!", {
      streamId,
      userId: auth.userId,
      error: streamResult.error.message,
    });

    return Response.json({ error: { message: "Error: Failed to resume stream!" } }, { status: 500 });
  }

  logger.info("[Chat] Cancelled the stream!", { userId: auth.userId, streamId });
  return Response.json({ success: streamResult.value });
});

chatRouter.get("/chat", async function (ctx) {
  const { streamId } = ctx.req.query();
  const auth = ctx.get("auth");

  if (!streamId) {
    logger.error("[Chat Error]: Missing streamId!", { streamId });
    return Response.json({ error: { message: "Error: Missing streamId!" } }, { status: 400 });
  }

  const streamResult = await redisStreamClient.resumeStreamForUser({
    requestId: streamId,
    userId: auth.userId,
  });

  if (streamResult.isErr()) {
    if (StreamNotFoundError.is(streamResult.error)) {
      logger.error("[Chat Error]: Stream not found!", { userId: auth.userId, streamId });
      return Response.json({ error: { message: "Error: Stream not found!" } }, { status: 404 });
    }

    logger.error("[Chat Error]: Failed to resume chat streaming!", {
      streamId,
      userId: auth.userId,
      error: streamResult.error.message,
    });

    return Response.json({ error: { message: "Error: Failed to resume stream!" } }, { status: 500 });
  }

  logger.info("[Chat] Resuming chat streaming!", { userId: auth.userId, streamId });
  return new Response(streamResult.value, { headers: getStreamResponseHeaders(streamId) });
});

chatRouter.post("/chat", async function (ctx) {
  const auth = ctx.get("auth");
  const requestId = ctx.get("requestId");

  const userId = auth.userId;

  const requestBody = await ctx.req.json<JSONValue>();
  const validateResult = await validateRequestBody(requestBody);

  if (validateResult.isErr()) {
    const errorResponse = getValidationErrorResponse(validateResult.error);

    logger.error("Received invalid chat request body", { err: validateResult.error });
    return Response.json({ error: { message: errorResponse.message } }, { status: errorResponse.status });
  }

  const validatedBody = validateResult.value;
  const convexClient = await createServerConvexClient(ctx);

  const userPointsResult = await consumeUserPoints(ctx);
  const refundReservedUsage = createReservedUsageRefunder(ctx);

  if (userPointsResult.isErr()) {
    const limitMessage: string = userPointsResult.error.match({
      UserMessageLimitReachedError: function (limitError) {
        return limitError.message;
      },
    });

    await convexClient.mutation(api.functions.messages.updateErrorMessage, {
      messageId: validatedBody.assistantMessageId,
      error: limitMessage,
      metadata: {
        model: { request: validatedBody.model.uniqueId, response: null },
        modelParams: validatedBody.modelParams,
      },
    });

    logger.error("[Chat Error]: User max message limit reached!", {
      userId,
      used: userPointsResult.error.usage.used,
      base: userPointsResult.error.usage.base,
      resetType: userPointsResult.error.usage.resetType,
    });

    return Response.json({ error: { message: limitMessage } }, { status: 429 });
  }

  try {
    const metadata: ChatMetadata = {
      model: { request: validatedBody.model.uniqueId, response: null },
      finishReason: null,
      timeToFirstTokenMs: 0,
      usages: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      durations: { request: 0, reasoning: 0, text: 0 },

      modelParams: validatedBody.modelParams,
    };

    const systemInstruction = await buildSystemPrompts(ctx, metadata);

    const agent = buildChatAgent({
      systemInstruction,
      tools: validatedBody.tools,
      modelId: validatedBody.model.id,
      providerOptions: validatedBody.providerOptions,
      reasoning: validatedBody.sdkReasoning,
    });

    const streamHandleResult = await redisStreamClient.createStreamForUser({ requestId, userId });

    if (streamHandleResult.isErr()) {
      await refundReservedUsage({
        userId,
        requestId,
        threadId: validatedBody.threadId,
        assistantMessageId: validatedBody.assistantMessageId,
        reason: "stream-handle-create",
        error: streamHandleResult.error,
      });

      logger.error("[Chat Error]: Failed to create resumable stream handle!", {
        requestId,
        userId,
        error: streamHandleResult.error,
      });

      return Response.json({ error: { message: "Error: Failed to initialize stream!" } }, { status: 500 });
    }

    const startTime = Date.now();
    const streamHandle = streamHandleResult.value;
    const messageMetadataHandler = createMessageMetadataHandler({ metadata, startTime });

    if (validatedBody.retryAttemptId) {
      const retryMarkedStreaming = await convexClient.mutation(
        api.functions.messages.markRetryAttemptStreaming,
        {
          retryAttemptId: validatedBody.retryAttemptId,
          assistantMessageId: validatedBody.assistantMessageId,
          resumableStreamId: requestId,
        },
      );

      if (!retryMarkedStreaming) {
        await refundReservedUsage({
          userId,
          requestId,
          threadId: validatedBody.threadId,
          assistantMessageId: validatedBody.assistantMessageId,
          reason: "retry-attempt-start",
        });
        await redisStreamClient.cancelStreamForUser({ requestId, userId });
        return Response.json({ error: { message: "This retry is no longer active." } }, { status: 409 });
      }
    }

    const stream = await agent.stream({
      abortSignal: streamHandle.abortSignal,
      messages: validatedBody.modelMessages,
    });

    if (!validatedBody.retryAttemptId) {
      void generateNewThreadTitleAndSave(convexClient, { threadId: validatedBody.threadId });
    }

    const uiMessageStream = toUIMessageStream({
      stream: stream.stream,
      tools: agent.tools,
      generateMessageId: () => requestId,
      originalMessages: validatedBody.messages,

      sendFinish: true,
      sendSources: true,
      sendReasoning: true,

      messageMetadata: messageMetadataHandler,
      onError: function (rawError) {
        void redisStreamClient.cancelStreamForUser({ requestId, userId: auth.userId });
        void refundReservedUsage({
          userId,
          requestId,
          threadId: validatedBody.threadId,
          assistantMessageId: validatedBody.assistantMessageId,
          reason: "stream-error",
          error: rawError,
        });

        logger.error("[Chat] An error occurred", rawError instanceof Error ? rawError : new Error(String(rawError)));

        if (APICallError.isInstance(rawError)) {
          return "The AI provider returned an error. Please try again in a moment.";
        }

        return "An error has occurred while processing your request. Please try again.";
      },

      onEnd: async function ({ responseMessage, isAborted }) {
        if (isAborted) {
          logger.info("[Chat] Request aborted by user", { userId, threadId: validatedBody.threadId });
          metadata.finishReason = "aborted";
        }

        try {
          const attachments = await handleUploadFileAttachment(ctx, validatedBody.threadId, responseMessage);
          const parts = finalizeStreamParts(responseMessage);

          const shouldTrack = await convexClient.mutation(api.functions.messages.updateFinishedMessageById, {
            messageId: validatedBody.assistantMessageId,
            updates: { metadata, parts, attachments },
          });

          if (shouldTrack) {
            void convexClient.action(api.functions.messages.trackFinishedMessageById, {
              messageId: validatedBody.assistantMessageId,
            });
          }
        } finally {
          await redisStreamClient.cancelStreamForUser({ requestId, userId: auth.userId });
        }
      },
    });

    return createUIMessageStreamResponse({
      stream: uiMessageStream.pipeThrough(batchMessageStream()),
      status: 200,
      headers: getStreamResponseHeaders(requestId),
      consumeSseStream: async function ({ stream: sseStream }) {
        logger.debug("[Chat] Creating resumable stream", { userId, requestId });

        await Promise.allSettled([
          streamHandle.startStream(sseStream),
          convexClient.mutation(api.functions.messages.updateMessageById, {
            messageId: validatedBody.assistantMessageId,
            updates: { status: "streaming", resumableStreamId: requestId, metadata },
          }),
        ]);
      },
    });
  } catch (error) {
    await refundReservedUsage({
      userId,
      requestId,
      threadId: validatedBody.threadId,
      assistantMessageId: validatedBody.assistantMessageId,
      reason: "chat-fatal",
      error,
    });

    await convexClient.mutation(api.functions.messages.updateErrorMessage, {
      messageId: validatedBody.assistantMessageId,
      error: "An error has occurred while processing your request. Please try again.",
      metadata: {
        model: { request: validatedBody.model.uniqueId, response: null },
        modelParams: validatedBody.modelParams,
      },
    });

    logger.error("[Chat Fatal Error]: Failed to process chat request", {
      userId,
      requestId,
      threadId: validatedBody.threadId,
      assistantMessageId: validatedBody.assistantMessageId,
      error,
    });

    return Response.json(
      { error: { message: "An error has occurred while processing your request. Please try again." } },
      { status: 500 },
    );
  }
});
