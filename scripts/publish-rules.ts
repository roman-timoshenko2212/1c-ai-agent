import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileRules, publishRules } from "../src/knowledge/rules.ts";
import type { Entity } from "../src/onec/schema.ts";

const dir = resolve(process.env.APP_DATA_DIR || "runtime");
const snapshot = join(dir, "publication-schema.json");
if (!existsSync(snapshot))
  throw new Error("Сначала войдите в чат под учётной записью 1С, чтобы получить схему активной публикации.");
const data = JSON.parse(readFileSync(snapshot, "utf8")) as {
  entities: [string, Entity][];
  balances: [string, Entity][];
};
const edition = compileRules(resolve(process.env.COMPANY_RULES_DIR || "knowledge/company"), {
  entities: new Map(data.entities),
  balances: new Map(data.balances),
});
publishRules(join(dir, "company.json"), edition);
console.log("Опубликована редакция " + edition.version + ". Разделов: " + edition.rules.length);
