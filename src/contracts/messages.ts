import { Ajv } from "ajv";

const outcomes = ["answer", "clarification", "insufficient_data"] as const;
export interface MessageInput { requestId: string; text: string }
export interface MessageOutput extends MessageInput {
  messageId: string;
  outcome: typeof outcomes[number];
}

const text = { type: "string", minLength: 1, pattern: "\\S" } as const;
const validator = new Ajv();

export const messageInputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["requestId", "text"],
  properties: { requestId: text, text },
} as const;

export const messageOutputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["requestId", "messageId", "text", "outcome"],
  properties: { requestId: text, messageId: text, text, outcome: { type: "string", enum: outcomes } },
} as const;

export const isMessageInput = validator.compile<MessageInput>(messageInputSchema);
export const isMessageOutput = validator.compile<MessageOutput>(messageOutputSchema);
