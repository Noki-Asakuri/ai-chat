import { api } from "@ai-chat/backend/convex/_generated/api";
import type { Id } from "@ai-chat/backend/convex/_generated/dataModel";
import { chatModelParamsSchema } from "@ai-chat/shared/chat/request";

import { TRPCError } from "@trpc/server";
import { z } from "zod/v4";

import { generateThreadTitleFromPartsAndSave } from "../../libs/ai/actions/generate-thread-title";
import { createServerConvexClient } from "../../libs/convex";

import { protectedProcedure, router } from "../index";

const threadIdSchema = z.string().pipe(z.custom<Id<"threads">>());
const profileIdSchema = z.string().pipe(z.custom<Id<"profiles">>());

export const threadRouter = router({
  syncModelConfig: protectedProcedure
    .input(
      z.object({
        threadId: threadIdSchema.optional(),
        model: z.string(),
        modelParams: chatModelParamsSchema.extend({
          // Left out when the thread follows its group's default; null means no profile.
          profile: profileIdSchema.nullish(),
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
    const token = await convexClient.mutation(api.functions.threads.beginTitleRegeneration, {
      threadId,
      expectedTitle: title,
    });
    if (token === null) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "The title changed while this was starting. Try again.",
      });
    }

    let saved: boolean;
    try {
      saved = await generateThreadTitleFromPartsAndSave(convexClient, {
        threadId,
        parts: firstUser.parts,
        regenerationToken: token,
      });
    } catch (error) {
      await convexClient.mutation(api.functions.threads.rollbackTitleRegeneration, { threadId, token });
      throw error;
    }

    // A rename or a newer regeneration took over, so this result was dropped and shouldn't report success.
    if (!saved) {
      throw new TRPCError({ code: "CONFLICT", message: "A newer title replaced this one" });
    }

    return { ok: true };
  }),
});
