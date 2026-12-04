import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync, renameSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { Ajv } from "ajv";
import type { Filter } from "../onec/query.ts";
import type { Entity } from "../onec/schema.ts";
import { condition } from "../onec/query.ts";

export interface Rule {
  id: string;
  title: string;
  aliases: string[];
  entity?: string;
  text: string;
  file: string;
  kind?: "lookup" | "balance";
  pending?: boolean;
  filters?: Filter[];
  dimensions?: string[];
  fields?: string[];
}
export interface Edition {
  version: string;
  rules: Rule[];
}

const strings = { type: "array", items: { type: "string", minLength: 1 } };
const valid = new Ajv().compile<Rule>({
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "aliases", "text", "file"],
  properties: {
    id: { type: "string", pattern: "^[a-z0-9_-]+$" },
    title: { type: "string" },
    aliases: strings,
    entity: { type: "string" },
    kind: { enum: ["lookup", "balance"] },
    pending: { type: "boolean" },
    text: { type: "string" },
    file: { type: "string" },
    dimensions: strings,
    fields: strings,
    filters: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["field", "op", "value"],
        properties: { field: { type: "string" }, op: { type: "string" }, value: { type: "string" } },
      },
    },
  },
});

export function compileRules(
  folder: string,
  schema?: { entities: Map<string, Entity>; balances: Map<string, Entity> },
): Edition {
  const rules: Rule[] = [];
  const labels = new Set<string>();
  for (const file of readdirSync(folder)
    .filter((f) => f.endsWith(".md"))
    .sort()) {
    const source = readFileSync(join(folder, file), "utf8").replace(/\r\n/g, "\n");
    for (const section of source.split(/^## /m).slice(1)) {
      const [title, ...lines] = section.split("\n");
      const content = lines.join("\n").trim();
      const block = content.match(/^```ya?ml\n([\s\S]*?)\n```/m);
      const data = block ? parse(block[1], { maxAliasCount: 0 }) : {};
      const rule = {
        ...data,
        id: data.id ?? "term-" + createHash("sha256").update(title).digest("hex").slice(0, 12),
        aliases: data.aliases ?? [title.trim()],
        title: title.trim(),
        text: content.replace(block?.[0] ?? "", "").trim(),
        file,
      };
      if (!valid(rule)) throw new Error("Проверьте поля и типы правила в " + file);
      for (const key of new Set([rule.id, ...rule.aliases.map((s: string) => s.toLowerCase().trim())])) {
        if (labels.has(key)) throw new Error("Неоднозначное правило: " + key);
        labels.add(key);
      }
      if (!rule.pending && (rule.filters?.length || rule.kind === "balance") && !rule.entity)
        throw new Error("Правилу требуется источник.");
      if (rule.kind === "balance" && !rule.pending && (!rule.fields?.length || !rule.dimensions?.length))
        throw new Error("Задайте поля и измерения остатка.");
      if (schema && rule.entity && !rule.pending) {
        const source = schema.entities.get(rule.entity);
        const result = rule.kind === "balance" ? schema.balances.get(rule.entity) : source;
        if (!source || !result) throw new Error("В публикации нет источника правила " + rule.id);
        for (const f of rule.filters ?? []) condition(source, f);
        for (const name of rule.fields ?? [])
          if (!Object.hasOwn(result.fields, name)) throw new Error("Поле результата отсутствует: " + name);
        for (const dimension of rule.dimensions ?? []) {
          if (!Object.hasOwn(source.fields, dimension) && !Object.hasOwn(source.fields, dimension + "_Key"))
            throw new Error("Измерение отсутствует: " + dimension);
        }
      }
      rules.push(rule);
    }
  }
  if (!rules.length) throw new Error("В каталоге правил нет разделов второго уровня.");
  return { version: createHash("sha256").update(JSON.stringify(rules)).digest("hex").slice(0, 16), rules };
}

export function publishRules(file: string, edition: Edition) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID();
  writeFileSync(tmp, JSON.stringify(edition), { mode: 0o600 });
  renameSync(tmp, file);
}

export function currentRules(
  file: string,
  seed: string,
  schema?: { entities: Map<string, Entity>; balances: Map<string, Entity> },
): Edition {
  if (!existsSync(file)) {
    if (!schema) throw new Error("Сначала требуется проверить правила по схеме публикации.");
    publishRules(file, compileRules(seed, schema));
  }
  return JSON.parse(readFileSync(file, "utf8")) as Edition;
}

export function matchingRules(edition: Edition, question: string) {
  const text = question.toLowerCase().replaceAll("ё", "е");
  return edition.rules.filter((rule) =>
    rule.aliases.some((term) => text.includes(term.toLowerCase().replaceAll("ё", "е"))),
  );
}
