import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { generateKeyPair, exportSPKI, SignJWT } from "jose";
import { fixture, orders } from "./fixture.ts";
import { isMessageOutput } from "../src/contracts/messages.ts";

test("a denied 1C read stays distinct from a missing order and rejected credentials revoke the session", async (t) => {
  let code = 403;
  const f = await fixture(t, {
    rows: () => new Response(null, { status: code }),
    model: async (_c, turn) => {
      await turn.tool("read_rows", { entity: orders, fields: ["Number"] });
      await turn.tool("present", { outcome: "insufficient_data", text: "В выборке нет заказов." });
      return "";
    },
  });
  const sid = await f.login(),
    id = await f.chat(sid);
  const denied = await f.ask(sid, id);
  assert.equal(denied.json().outcome, "insufficient_data");
  assert.match(denied.json().text, /отклонила чтение/);
  code = 401;
  assert.equal((await f.ask(sid, id, "next")).statusCode, 401);
  assert.equal((await f.request("GET", "/v1/session", sid)).statusCode, 401);
});

test("through HTTP, two employees read with their credentials and can open only their own history", async (t) => {
  const f = await fixture(t);
  const [a, b] = await Promise.all([f.login("Ирина"), f.login("Борис")]);
  const [ca, cb] = await Promise.all([f.chat(a), f.chat(b)]);
  const [ra, rb] = await Promise.all([f.ask(a, ca), f.ask(b, cb)]);
  for (const [res, name, other] of [
    [ra, "Ирина", "Борис"],
    [rb, "Борис", "Ирина"],
  ] as const) {
    assert.equal(res.statusCode, 200);
    assert.ok(isMessageOutput(res.json()));
    assert.ok(res.json().text.includes("номер-" + name));
    assert.ok(!res.json().text.includes(other));
  }
  assert.deepEqual(f.reads.map((r) => r.login).sort(), ["Борис", "Ирина"]);
  assert.ok(
    f.reads.every((r) => r.method === "GET" && r.url.searchParams.get("$select") === "Number,СуммаДокумента"),
  );
  assert.deepEqual(
    (await f.request("GET", "/v1/chats", a)).json().chats.map((s: { chatId: string }) => s.chatId),
    [ca],
  );
  for (const id of [cb, randomUUID()]) {
    assert.equal((await f.request("GET", "/v1/chats/" + id + "/messages", a)).statusCode, 404);
    assert.equal((await f.ask(a, id)).statusCode, 404);
  }
  assert.equal(f.reads.length, 2);
  assert.equal((await f.request("DELETE", "/v1/session", a)).statusCode, 204);
  assert.equal((await f.ask(a, ca)).statusCode, 401);
  const next = await f.login("Ирина");
  assert.notEqual(a, next);
  const history = (await f.request("GET", "/v1/chats/" + ca + "/messages", next)).json().messages;
  assert.deepEqual(
    history.map((m: { role: string }) => m.role),
    ["user", "assistant"],
  );
  assert.equal(history[1].text, ra.json().text);
});

test("strict HTTP contracts ignore no client-supplied privilege, model or identity fields", async (t) => {
  const f = await fixture(t);
  const sid = await f.login(),
    id = await f.chat(sid);
  for (const extra of [
    { userId: "employee-b" },
    { model: "another" },
    { tools: [] },
    { credentials: {} },
    { provider: "another" },
  ]) {
    const r = await f.request("POST", "/v1/chats/" + id + "/messages", sid, {
      requestId: randomUUID(),
      text: "Заказ",
      ...extra,
    });
    assert.equal(r.statusCode, 400);
  }
  assert.equal((await f.request("POST", "/v1/chats", sid, { owner: "someone" })).statusCode, 400);
  assert.equal(
    (await f.request("POST", "/v1/session", undefined, { username: "Ирина", password: "неверно" }))
      .statusCode,
    401,
  );
  const res = await f.app.inject({
    method: "DELETE",
    url: "/v1/session",
    headers: { host: "127.0.0.1:4317", origin: "https://other.example", cookie: sid },
  });
  assert.equal(res.statusCode, 403);
  assert.equal((await f.request("GET", "/v1/session", sid)).statusCode, 200);
  assert.equal(f.reads.length, 0);
});

test("concurrent delivery reserves one turn, replay returns the original response", async (t) => {
  const begun = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>();
  let count = 0;
  const f = await fixture(t, {
    model: async (_c, turn) => {
      count++;
      begun.resolve();
      await finish.promise;
      await turn.tool("present", { outcome: "clarification", text: "Укажите номер заказа." });
      return "";
    },
  });
  const sid = await f.login(),
    id = await f.chat(sid);
  const running = f.ask(sid, id);
  await begun.promise;
  assert.equal((await f.ask(sid, id)).json().error, "in_progress");
  assert.equal((await f.ask(sid, id, "second")).statusCode, 409);
  finish.resolve();
  const result = await running;
  assert.deepEqual((await f.ask(sid, id)).json(), result.json());
  assert.equal((await f.ask(sid, id, "request-1", "Другой текст")).json().error, "request_conflict");
  assert.equal(count, 1);
});

test("upstream failure is retryable using the same request ID and is distinct from an empty collection", async (t) => {
  let available = false;
  const f = await fixture(t, {
    rows: () => (available ? Response.json({ value: [] }) : new Response(null, { status: 503 })),
    model: async (_c, turn) => {
      const page = (await turn.tool("read_rows", { entity: orders, fields: ["Number"] })) as {
        rows: unknown[];
      };
      if (!page.rows.length)
        await turn.tool("present", {
          outcome: "insufficient_data",
          text: "По доступным данным заказ найти не удалось.",
        });
      return "";
    },
  });
  const sid = await f.login(),
    id = await f.chat(sid);
  const failed = await f.ask(sid, id);
  assert.equal(failed.statusCode, 503);
  assert.equal(
    (await f.request("GET", "/v1/chats/" + id + "/messages", sid)).json().messages[0].state,
    "interrupted",
  );
  available = true;
  const result = await f.ask(sid, id);
  assert.equal(result.json().outcome, "insufficient_data");
  assert.equal((await f.request("GET", "/v1/chats/" + id + "/messages", sid)).json().messages.length, 2);
});

test("revoking a binding during a model turn prevents the result from being persisted", async (t) => {
  const begun = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>();
  const f = await fixture(t, {
    model: async (_c, turn) => {
      begun.resolve();
      await finish.promise;
      await turn.tool("present", { outcome: "clarification", text: "Какой заказ?" });
      return "";
    },
  });
  const sid = await f.login(),
    id = await f.chat(sid);
  const response = f.ask(sid, id);
  await begun.promise;
  const accounts = JSON.parse(readFileSync(f.accountsFile, "utf8"));
  accounts[0].disabled = true;
  writeFileSync(f.accountsFile, JSON.stringify(accounts));
  finish.resolve();
  assert.equal((await response).statusCode, 401);
  assert.equal((await f.request("GET", "/v1/session", sid)).statusCode, 401);
  accounts[0].disabled = false;
  writeFileSync(f.accountsFile, JSON.stringify(accounts));
  const history = (await f.request("GET", "/v1/chats/" + id + "/messages", await f.login())).json().messages;
  assert.equal(history.length, 1);
  assert.equal(history[0].state, "interrupted");
});

test("CRM verifies the issuer, audience, freshness, one-time token and linked employee", async (t) => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const issuer = "https://crm.example",
    audience = "employee-chat";
  const f = await fixture(t, { crm: { issuer, audience, publicKey: await exportSPKI(publicKey) } });
  const sign = (sub: string, aud = audience, iat = Math.floor(Date.now() / 1000), iss = issuer) =>
    new SignJWT({})
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(iss)
      .setAudience(aud)
      .setSubject(sub)
      .setJti(randomUUID())
      .setIssuedAt(iat)
      .setExpirationTime(iat + 90)
      .sign(privateKey);
  const exchange = (assertion: string, cookie?: string) =>
    f.request("POST", "/v1/session/exchange", cookie, { assertion });
  for (const token of [
    await sign("unlinked"),
    await sign("crm-17", "other"),
    await sign("crm-17", audience, 1),
    await sign("crm-17", audience, undefined, "https://other.example"),
  ]) {
    assert.equal((await exchange(token)).statusCode, 401);
  }
  const token = await sign("crm-17");
  const good = await exchange(token);
  assert.equal(good.statusCode, 200);
  assert.equal(good.json().connected, false);
  const sid = good.cookies[0].name + "=" + good.cookies[0].value;
  assert.equal((await exchange(token)).statusCode, 401);
  assert.equal((await f.ask(sid, await f.chat(sid))).json().error, "onec_login_required");
  assert.equal(
    (await f.request("POST", "/v1/session", sid, { username: "Борис", password: "пароль-Борис" })).statusCode,
    403,
  );
  const linked = await f.request("POST", "/v1/session", sid, { username: "Ирина", password: "пароль-Ирина" });
  assert.equal(linked.statusCode, 200);
  assert.equal(linked.json().connected, true);
  assert.equal((await f.request("GET", "/v1/session", sid)).statusCode, 401);
});
