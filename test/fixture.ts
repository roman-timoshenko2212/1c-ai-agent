import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { buildApp } from "../src/server/app.ts";
import type { Config } from "../src/server/config.ts";
import type { runHarness } from "../src/agent/harness.ts";

export const orders = "Document_ЗаказПокупателя";
export const metadata = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx">
<edmx:DataServices><Schema Namespace="StandardODATA" xmlns="http://schemas.microsoft.com/ado/2009/11/edm">
<EntityType Name="Document_ЗаказПокупателя"><Key><PropertyRef Name="Ref_Key"/></Key>
<Property Name="Ref_Key" Type="Edm.Guid" Nullable="false"/><Property Name="Number" Type="Edm.String"/>
<Property Name="Date" Type="Edm.DateTime"/><Property Name="СуммаДокумента" Type="Edm.Decimal"/>
<Property Name="ВалютаДокумента_Key" Type="Edm.Guid"/><Property Name="Posted" Type="Edm.Boolean"/></EntityType>
<EntityContainer Name="StandardODATA"><EntitySet Name="Document_ЗаказПокупателя" EntityType="StandardODATA.Document_ЗаказПокупателя"/></EntityContainer>
</Schema></edmx:DataServices></edmx:Edmx>`;

const origin = "http://127.0.0.1:4317";
const bindings = [
  { id: "employee-a", login: "Ирина", crmSubject: "crm-17" },
  { id: "employee-b", login: "Борис", crmSubject: "crm-32" },
];
export type Model = typeof runHarness;
type Options = { model?: Model; crm?: Config["crm"]; rows?: (login: string, url: URL) => Response };
export async function fixture(t: TestContext, options: Options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "onec-app-test-"));
  const accountsFile = join(dir, "accounts.json");
  writeFileSync(accountsFile, JSON.stringify(bindings));
  const reads: { login: string; url: URL; method?: string }[] = [];
  const send: typeof fetch = async (target, init) => {
    const url = new URL(String(target));
    const header = new Headers(init?.headers).get("authorization");
    if (!header) return new Response(null, { status: 401 });
    const [login, password] = Buffer.from(header.slice(6), "base64").toString("utf8").split(":");
    if (!bindings.some((b) => b.login === login) || password !== "пароль-" + login)
      return new Response(null, { status: 401 });
    if (url.pathname.endsWith("/$metadata")) return new Response(metadata);
    reads.push({ login, url, method: init?.method });
    return (
      options.rows?.(login, url) ??
      Response.json({ value: [{ Number: "номер-" + login, СуммаДокумента: "12.30" }] })
    );
  };
  const model: Model =
    options.model ??
    (async (_config, turn) => {
      const data = (await turn.tool("read_rows", {
        entity: orders,
        fields: ["Number", "СуммаДокумента"],
      })) as { result: string };
      await turn.tool("present", {
        outcome: "answer",
        text: "Заказ [[" + data.result + ".1.Number]], сумма [[" + data.result + ".1.СуммаДокумента]].",
      });
      return "";
    });
  const config: Config = {
    dir,
    origin,
    accountsFile,
    publication: "https://base.example/internal/odata/standard.odata",
    rulesDir: resolve("knowledge/company"),
    crm: options.crm,
    model: { key: "fixture", model: "server-model", workRoot: join(dir, "harness") },
  };
  const app = await buildApp(config, { send, runModel: model });
  await app.ready();
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const request = (method: "GET" | "POST" | "DELETE", url: string, cookie?: string, body?: object) =>
    app.inject({
      method,
      url,
      headers: { host: new URL(origin).host, origin, ...(cookie ? { cookie } : {}) },
      ...(body ? { payload: body } : {}),
    });
  const login = async (name = bindings[0].login) => {
    const res = await request("POST", "/v1/session", undefined, {
      username: name,
      password: "пароль-" + name,
    });
    assert.equal(res.statusCode, 200, res.body);
    return res.cookies[0].name + "=" + res.cookies[0].value;
  };
  const chat = async (cookie: string) => {
    const res = await request("POST", "/v1/chats", cookie, {});
    assert.equal(res.statusCode, 201, res.body);
    return res.json().chatId as string;
  };
  const ask = (sid: string, id: string, requestId = "request-1", text = "Мой заказ") =>
    request("POST", "/v1/chats/" + id + "/messages", sid, { requestId, text });
  return { app, request, dir, accountsFile, reads, login, chat, ask };
}
