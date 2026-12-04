import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { Decimal } from "decimal.js";
import { createReader } from "../../src/onec/reader.ts";

function required(key: string) {
  if (!process.env[key]) throw new Error("Заполните переменную " + key + " для ручной проверки боевой базы.");
  return process.env[key]!;
}

test("в окне чата сумма и валюта совпадают с личным чтением боевой 1С", { timeout: 245000 }, async () => {
  const username = required("ONEC_USER_A"),
    password = required("ONEC_PASSWORD_A");
  const reader = createReader(
    required("ONEC_PUBLICATION"),
    undefined,
    fetch,
    process.env.ONEC_TRUSTED_HTTP_ORIGIN,
  );
  const credentials = { username, password };
  const pageOfOrders = await reader.collection(
    "Document_ЗаказПокупателя",
    {
      $select: "Number,Date,СуммаДокумента,ВалютаДокумента_Key",
      $orderby: "Date desc,Ref_Key",
      $top: "1",
    },
    credentials,
    AbortSignal.timeout(20000),
  );
  const order = pageOfOrders.value[0];
  assert.ok(order?.Number && order?.Date, "Нужен доступный заказ с заполненными номером и датой.");
  const ref = String(order.ВалютаДокумента_Key);
  assert.match(ref, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i, "Нужен заказ с указанной валютой.");
  const currency = (
    await reader.collection(
      "Catalog_Валюты",
      {
        $select: "Description",
        $filter: "Ref_Key eq guid'" + ref + "'",
        $top: "1",
      },
      credentials,
      AbortSignal.timeout(20000),
    )
  ).value[0];
  assert.ok(currency?.Description, "Нужно доступное наименование валюты.");
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || undefined,
    headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.goto(process.env.APP_ORIGIN || "http://127.0.0.1:4317");
    await page.locator("#username").fill(username);
    await page.locator("#password").fill(password);
    await page.locator(".primary").click();
    await page.locator("#new").waitFor({ timeout: 65000 });
    await page.locator("#new").click();
    const editor = page.locator("deep-chat").locator('[contenteditable="true"]').first();
    const response = page.waitForResponse(
      (r) => r.url().endsWith("/messages") && r.request().method() === "POST",
      { timeout: 185000 },
    );
    await editor.fill(
      "По заказу покупателя с точным номером «" +
        order.Number +
        "» от " +
        String(order.Date).slice(0, 10) +
        " назови сумму и валюту из документа.",
    );
    await editor.press("Enter");
    const result = await response;
    assert.equal(result.status(), 200);
    const message = await result.json();
    assert.equal(message.outcome, "answer");
    const amount = new Decimal(String(order.СуммаДокумента));
    const numbers = String(message.text).match(/\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?/g) ?? [];
    assert.ok(
      numbers.some((n) => new Decimal(n.replace(/\s/g, "").replace(",", ".")).eq(amount)),
      "Сумма ответа должна совпадать с документом.",
    );
    assert.ok(
      String(message.text).toLowerCase().includes(String(currency.Description).toLowerCase()),
      "Валюта должна совпадать со справочником.",
    );
    await page.waitForFunction(() =>
      document.querySelector("deep-chat")?.shadowRoot?.textContent?.includes("Источник: 1С"),
    );
    await page.locator("#logout").click();
    await page.locator("#username").waitFor();
  } finally {
    await browser.close();
  }
});
