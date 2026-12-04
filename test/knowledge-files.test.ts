import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspace } from "../src/files/workspace.ts";
import { Schema } from "../src/onec/schema.ts";
import { queryFor } from "../src/onec/query.ts";
import { compileRules, currentRules, matchingRules, publishRules } from "../src/knowledge/rules.ts";
import { fixture, metadata, orders } from "./fixture.ts";

test("an order identifier cannot be used to pass off a made-up amount as sourced", async (t) => {
  const f = await fixture(t, {
    model: async (_c, turn) => {
      const data = (await turn.tool("read_rows", {
        entity: orders,
        fields: ["Number", "СуммаДокумента"],
      })) as { result: string };
      const wrong = (await turn.tool("present", {
        outcome: "answer",
        text: "Заказ [[" + data.result + ".1.Number]], сумма 987654.",
      })) as { error?: string };
      assert.ok(wrong.error);
      await turn.tool("present", {
        outcome: "answer",
        text: "Сумма [[" + data.result + ".1.СуммаДокумента]].",
      });
      return "";
    },
  });
  const sid = await f.login(),
    id = await f.chat(sid);
  const response = await f.ask(sid, id);
  assert.equal(response.statusCode, 200);
  assert.ok(!response.json().text.includes("987654"));
});

function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "onec-context-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("company rules publish atomically and add mandatory typed predicates to every read", (t) => {
  const dir = temporary(t),
    draft = join(dir, "rules"),
    published = join(dir, "published.json");
  mkdirSync(draft);
  const schema = new Schema(metadata);
  function stage(value: string, field = "Posted") {
    writeFileSync(
      join(draft, "orders.md"),
      [
        "## Заказ компании",
        "```yaml",
        "id: orders",
        "aliases: [заказ]",
        "kind: lookup",
        "entity: " + orders,
        "filters:",
        "  - { field: " + field + ', op: eq, value: "' + value + '" }',
        "```",
        "Применяется обязательный отбор.",
      ].join("\n"),
    );
  }
  stage("true");
  const first = compileRules(draft, schema);
  publishRules(published, first);
  stage("false");
  const second = compileRules(draft, schema);
  assert.notEqual(first.version, second.version);
  assert.equal(currentRules(published, draft).version, first.version);
  const old = matchingRules(first, "Найди заказ")[0],
    updated = matchingRules(second, "Мой заказ")[0];
  const plan = {
    entity: orders,
    fields: ["Number"],
    filters: [{ field: "Number", op: "eq", value: "O'Brien 2" }],
    take: 2,
  };
  for (const [rule, flag] of [
    [old, "true"],
    [updated, "false"],
  ] as const) {
    const query = queryFor(schema.entity(orders), plan, rule.filters);
    assert.equal(query.$filter, "Posted eq " + flag + " and Number eq 'O''Brien 2'");
    assert.equal(query.$top, "3");
    assert.equal(query.$select, "Number");
  }
  publishRules(published, second);
  stage("bad", "НесуществующееПоле");
  assert.throws(() => compileRules(draft, schema));
  assert.equal(currentRules(published, draft).version, second.version);
});

test("personal notes persist between own chats, chat files remain local and concurrent edits require the current version", (t) => {
  const root = temporary(t);
  const first = workspace(root, "alice", "first", () => {}),
    next = workspace(root, "alice", "next", () => {});
  const other = workspace(root, "boris", "first", () => {});
  const original = first.write("memory", "предпочтения.md", "Показывать даты");
  first.write("chat", "задача.txt", "Для первой беседы");
  assert.equal(next.read("memory", "предпочтения.md").text, "Показывать даты");
  assert.deepEqual(next.list("chat"), []);
  assert.deepEqual(other.list("memory"), []);
  assert.deepEqual(other.list("chat"), []);
  const updated = next.write("memory", "предпочтения.md", "Добавлять валюту", original.version);
  assert.throws(() => first.write("memory", "предпочтения.md", "Старая правка", original.version), /Версия/);
  assert.throws(() => first.remove("memory", "предпочтения.md", original.version), /Версия/);
  first.remove("memory", "предпочтения.md", updated.version);
  assert.deepEqual(next.list("memory"), []);
  assert.throws(() => first.write("chat", "папка/файл.md", "текст"), /имя/);
  assert.throws(() => first.write("memory", "длинный.md", "я".repeat(32769)), /64 КиБ/);
  const revoked = workspace(root, "alice", "first", () => {
    throw new Error("Сеанс завершён");
  });
  assert.throws(() => revoked.read("chat", "задача.txt"), /Сеанс завершён/);
});

test("the total user file quota spans chats and releases capacity after a removal", (t) => {
  const root = temporary(t);
  const first = workspace(root, "alice", "first", () => {}),
    next = workspace(root, "alice", "next", () => {});
  const text = "X".repeat(65536);
  for (let i = 0; i < 64; i++) first.write("chat", i + ".txt", text);
  assert.throws(() => next.write("chat", "новый.md", "текст"), /4 МиБ/);
  const old = first.read("chat", "0.txt");
  first.remove("chat", "0.txt", old.version);
  next.write("chat", "новый.md", "текст");
  assert.equal(next.read("chat", "новый.md").text, "текст");
});

test("a server-grounded answer survives an empty final model event", async (t) => {
  const f = await fixture(t, {
    model: async (_c, turn) => {
      const data = (await turn.tool("read_rows", { entity: orders, fields: ["Number"] })) as {
        result: string;
      };
      await turn.tool("present", { text: "Номер: [[" + data.result + ".1.Number]].", outcome: "answer" });
      throw new Error("empty final model event");
    },
  });
  const login = await f.login(),
    chat = await f.chat(login);
  const res = await f.ask(login, chat);
  assert.equal(res.statusCode, 200);
  assert.ok(res.json().text.includes("номер-Ирина"));
});

test("an unsupported fact or missing evidence cannot be committed as an answer", async (t) => {
  const f = await fixture(t, {
    model: async (_c, turn) => {
      for (const text of ["Сумма 12345.", "Сумма [[r7.1.СуммаДокумента]]."]) {
        const result = (await turn.tool("present", { outcome: "answer", text })) as { error?: string };
        assert.ok(result.error);
      }
      return "Без подтверждения";
    },
  });
  const login = await f.login(),
    chat = await f.chat(login);
  const res = await f.ask(login, chat);
  assert.equal(res.statusCode, 502);
  assert.equal(res.json().error, "model_response");
});

test("partial pages cannot produce a total, and the stock rule remains pending", async (t) => {
  const f = await fixture(t, {
    rows: () => Response.json({ value: [{ Number: "первый" }, { Number: "второй" }] }),
    model: async (_c, turn) => {
      const page = (await turn.tool("read_rows", { entity: orders, fields: ["Number"], take: 1 })) as {
        result: string;
        more: boolean;
      };
      assert.equal(page.more, true);
      const sum = (await turn.tool("summarize", { result: page.result })) as { error?: string };
      assert.ok(sum.error);
      await turn.tool("present", { outcome: "answer", text: "Первый заказ.", table: page.result });
      return "";
    },
  });
  const sid = await f.login(),
    id = await f.chat(sid);
  const res = await f.ask(sid, id);
  assert.ok(res.json().text.includes("часть выборки"));
  assert.ok(!res.json().text.includes("второй"));
  const pending = await f.ask(sid, id, "stock", "Какие остатки по складам?");
  assert.equal(pending.json().outcome, "insufficient_data");
  assert.equal(f.reads.length, 1);
});

test("numeric aggregation uses decimal arithmetic and enforces a single currency", async (t) => {
  const f = await fixture(t, {
    rows: () =>
      Response.json({
        value: [
          { СуммаДокумента: "0.1", ВалютаДокумента_Key: "rub" },
          { СуммаДокумента: "0.2", ВалютаДокумента_Key: "rub" },
        ],
      }),
    model: async (_c, turn) => {
      const raw = (await turn.tool("read_rows", { entity: orders, fields: ["СуммаДокумента"] })) as {
        result: string;
      };
      assert.ok(
        (
          (await turn.tool("summarize", { result: raw.result, field: "СуммаДокумента" })) as {
            error?: string;
          }
        ).error,
      );
      const data = (await turn.tool("read_rows", {
        entity: orders,
        fields: ["СуммаДокумента", "ВалютаДокумента_Key"],
      })) as { result: string };
      const total = (await turn.tool("summarize", { result: data.result, field: "СуммаДокумента" })) as {
        result: string;
        rows: { Сумма: string }[];
      };
      assert.equal(total.rows[0].Сумма, "0.3");
      await turn.tool("present", { outcome: "answer", text: "Сумма: [[" + total.result + ".1.Сумма]]." });
      return "";
    },
  });
  const sid = await f.login(),
    id = await f.chat(sid);
  assert.equal((await f.ask(sid, id)).statusCode, 200);
});
