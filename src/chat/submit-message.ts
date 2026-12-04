import { isMessageInput, isMessageOutput, type MessageInput } from "../contracts/messages.ts";

// Only the server supplies these dependencies. The client supplies chatId and body.
export interface MessageServices {
  sessionOwner(): Promise<string | null>;
  ownsChat(userId: string, chatId: string): Promise<boolean>;
  submit(userId: string, chatId: string, message: MessageInput): Promise<unknown>;
}

export async function submitMessage(chatId: string, body: unknown, services: MessageServices) {
  const owner = await services.sessionOwner();
  if (!owner) return { status: 401, body: { error: "unauthenticated" } };
  if (!await services.ownsChat(owner, chatId)) return { status: 404, body: { error: "chat_not_found" } };
  if (!isMessageInput(body)) return { status: 400, body: { error: "invalid_message" } };

  const result = await services.submit(owner, chatId, body);
  if (await services.sessionOwner() !== owner) return { status: 401, body: { error: "unauthenticated" } };
  if (!isMessageOutput(result) || result.requestId !== body.requestId) {
    return { status: 502, body: { error: "invalid_response" } };
  }
  return { status: 200, body: result };
}
