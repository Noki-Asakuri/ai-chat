import type { Id, TableNames } from "@ai-chat/backend/convex/_generated/dataModel";

import { z } from "zod";

import type { ChatMessage } from "@/lib/types";

const GroupIdSchema = z.string().pipe(z.custom<Id<"groups">>());

// Builds a typed Convex group id for test fixtures without a type assertion.
export function testGroupId(id: string): Id<"groups"> {
  return GroupIdSchema.parse(id);
}

const ProfileIdSchema = z.string().pipe(z.custom<Id<"profiles">>());

// Builds a typed Convex profile id for test fixtures without a type assertion.
export function testProfileId(id: string): Id<"profiles"> {
  return ProfileIdSchema.parse(id);
}

// Builds a typed Convex id of any table for test fixtures without a type assertion.
export function testId<TableName extends TableNames>(id: string): Id<TableName> {
  return z.string().pipe(z.custom<Id<TableName>>()).parse(id);
}

// A message as the messages store holds it, saved now, with no files.
export function testMessage(
  fields: Pick<ChatMessage, "_id" | "threadId" | "messageId" | "role" | "status"> & Partial<ChatMessage>,
): ChatMessage {
  return {
    _creationTime: 0,
    userId: "user1",
    parts: [],
    attachments: [],
    createdAt: 0,
    updatedAt: 0,
    ...fields,
  };
}

export type NavigateCall = {
  to: string;
  params?: Record<string, string>;
  search?: Record<string, string | undefined>;
};
