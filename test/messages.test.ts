import assert from "node:assert/strict";
import test from "node:test";
import { submitMessage, type MessageServices } from "../src/chat/submit-message.ts";
import { isMessageInput, isMessageOutput } from "../src/contracts/messages.ts";

const question = { requestId: "req-1", text: "Какая сумма заказа?" };
const answer = { requestId: "req-1", messageId: "msg-1", text: "125 000 рублей", outcome: "answer" };
const owners = new Map([["chat-a", "employee-a"], ["chat-b", "employee-b"]]);

function fixture(user: string | null = "employee-a") {
  const calls: unknown[] = [];
  const services: MessageServices = {
    sessionOwner: async () => user,
    ownsChat: async (owner, chat) => owners.get(chat) === owner,
    submit: async (...args) => { calls.push(args); return answer; },
  };
  return { calls, services };
}

test("the authenticated owner, chosen chat and validated text reach the application", async () => {
  const { calls, services } = fixture("employee-b");
  assert.deepEqual(await submitMessage("chat-b", question, services), { status: 200, body: answer });
  assert.deepEqual(calls, [["employee-b", "chat-b", question]]);
});

test("foreign and unknown chats have the same response and never reach the agent", async () => {
  const { calls, services } = fixture();
  const foreign = await submitMessage("chat-b", question, services);
  assert.equal(foreign.status, 404);
  assert.deepEqual(await submitMessage("unknown", question, services), foreign);
  assert.deepEqual(calls, []);
});

test("a missing session cannot start work; revocation discards a pending answer", async () => {
  const { calls, services } = fixture(null);
  assert.equal((await submitMessage("chat-a", question, services)).status, 401);
  assert.deepEqual(calls, []);
  const started = fixture();
  started.services.submit = async () => {
    started.services.sessionOwner = async () => null;
    return answer;
  };
  assert.deepEqual(await submitMessage("chat-a", question, started.services),
    { status: 401, body: { error: "unauthenticated" } });
});

test("the shared client contract rejects server-only settings and malformed fields", async () => {
  const { calls, services } = fixture();
  for (const field of ["userId", "owner", "model", "baseUrl", "credentials", "history"]) {
    const body = { ...question, [field]: "client-supplied" };
    assert.equal((await submitMessage("chat-a", body, services)).status, 400, field);
  }
  for (const body of [null, [], {}, { text: "ok" }, { ...question, text: "  " }, { ...question, requestId: 7 }]) {
    assert.equal(isMessageInput(body), false);
  }
  assert.deepEqual(calls, []);
});

test("all documented outcomes validate and unrelated or internal replies never leave the module", async () => {
  for (const outcome of ["answer", "clarification", "insufficient_data"]) {
    assert.equal(isMessageOutput({ ...answer, outcome }), true);
  }
  for (const invalid of [{ ...answer, trace: "internal" }, { ...answer, requestId: "other" },
    { ...answer, outcome: "partial" }, { ...answer, messageId: "" }, { text: "ok" }]) {
    const { services } = fixture();
    services.submit = async () => invalid;
    assert.deepEqual(await submitMessage("chat-a", question, services),
      { status: 502, body: { error: "invalid_response" } });
  }
});
