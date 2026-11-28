import { api } from "@ai-chat/backend/convex/_generated/api";
import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";
import { chatModelParamsSchema } from "@ai-chat/shared/chat/request";

import { TRPCError } from "@trpc/server";
import { z } from "zod/v4";

import { generateThreadTitleFromPartsAndSave } from "../../libs/ai/actions/generate-thread-title";
import { createServerConvexClient } from "../../libs/convex";

import { protectedProcedure, router } from "../index";

const REGENERATING_TITLE = "Regenerating...";

const threadIdSchema = z.string().pipe(z.custom<Id<"threads">>());
const profileIdSchema = z.string().pipe(z.custom<Id<"profiles">>());

export const threadRouter = router({
  syncModelConfig: protectedProcedure
    .input(
      z.object({
        threadId: threadIdSchema.optional(),
        model: z.string(),
        modelParams: chatModelParamsSchema.extend({
          profile: profileIdSchema.nullish().default(null),
        }),
      }),
    )
    .mutation(async function ({ ctx, input }) {
      const convexClient = await createServerConvexClient(ctx.honoCtx);

      if (input.threadId) {
        await convexClient.mutation(api.functions.threads.updateThreadModelConfig, {
          threadId: input.threadId,
          latestModel: input.model,
          latestModelParams: input.modelParams,
        });

        return { ok: true };
      }

      return { ok: true };
    }),

  regenerateTitle: protectedProcedure.input(z.object({ threadId: threadIdSchema })).mutation(async function ({
    ctx,
    input,
  }) {
    const convexClient = await createServerConvexClient(ctx.honoCtx);
    const threadId = input.threadId;

    const { title } = await convexClient.query(api.functions.threads.getThreadTitle, { threadId });

    if (title === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Thread not found" });
    }

    const messages = await convexClient.query(api.functions.messages.getAllMessagesWithoutAttachments, {
      threadId,
    });

    if (messages.length === 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "No messages found" });
    }

    const firstUser = messages.find((message) => message.role === "user");
    if (!firstUser || firstUser.parts.length === 0) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "No user message found" });
    }

    // Only once there is something to summarize, so a failed check leaves the old title in place.
    await convexClient.mutation(api.functions.threads.updateThreadTitle, {
      threadId: threadId,
      title: REGENERATING_TITLE,
      // Not over a title saved since we read it, like an overlapping regeneration's result.
      onlyIfTitle: title,
    });

    try {
      await generateThreadTitleFromPartsAndSave(convexClient, { threadId, parts: firstUser.parts });
    } catch (error) {
      // Only while the placeholder is still there, since an overlapping request may already have saved a real
      // title. And never "restore" the placeholder itself, which is what an overlapping request read as the old title.
      if (title !== REGENERATING_TITLE) {
        await convexClient.mutation(api.functions.threads.updateThreadTitle, {
          threadId,
          title,
          onlyIfTitle: REGENERATING_TITLE,
        });
      }
      throw error;
    }

    return { ok: true };
  }),
});
