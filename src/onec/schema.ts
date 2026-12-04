import { parseEdmx } from "@1c-odata/metadata";
import { XMLParser } from "fast-xml-parser";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface Entity {
  name: string;
  fields: Record<string, string>;
  keys: string[];
}
const groups: Record<string, string> = {
  Document: "Documents",
  Catalog: "Catalogs",
  InformationRegister: "InformationRegisters",
  AccumulationRegister: "AccumulationRegisters",
};

function normalize(text: string) {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export class Schema {
  readonly entities = new Map<string, Entity>();
  readonly balances = new Map<string, Entity>();
  readonly configDir?: string;
  constructor(xml: string, configDir?: string) {
    this.configDir = configDir;
    const model = parseEdmx(xml);
    const types = new Map(model.entityTypes.map((type) => [type.name, type]));
    for (const type of model.complexTypes.filter((t) => t.name.endsWith("_Balance"))) {
      const name = type.name.slice(0, -"_Balance".length);
      this.balances.set(name, {
        name,
        fields: Object.fromEntries(type.properties.map((p) => [p.name, p.type])),
        keys: [],
      });
    }
    for (const set of model.entityContainer.entitySets) {
      const type = types.get(set.entityType.split(".").at(-1)!);
      if (!type || !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(set.name)) continue;
      const fields = Object.fromEntries(
        type.properties
          .filter((p) => p.type !== "Edm.Binary" && !p.type.startsWith("Collection("))
          .map((p) => [p.name, p.type]),
      );
      this.entities.set(set.name, { name: set.name, fields, keys: type.key });
    }
    if (!this.entities.size) throw new Error("Публикация не содержит доступных сущностей OData.");
  }

  search(term: string) {
    const words = term
      .split(/[\s_]+/)
      .map(normalize)
      .filter(Boolean);
    const joined = normalize(term);
    return [...this.entities.keys()]
      .map((name) => {
        const key = normalize(name);
        const score =
          key === joined
            ? 100
            : key.includes(joined)
              ? 30
              : words.reduce((n, w) => n + (key.includes(w) ? 2 : 0), 0);
        return { name, score };
      })
      .filter((e) => e.score > 0)
      .sort((a, b) => b.score - a.score || a.name.length - b.name.length)
      .slice(0, 20)
      .map((e) => e.name);
  }

  entity(name: string) {
    const entity = this.entities.get(name);
    if (!entity) throw new Error("Эта сущность отсутствует в доступной схеме. Используйте find_schema.");
    return entity;
  }

  describe(name: string) {
    const entity = this.entity(name);
    const [group, file] = name.split("_");
    let synonym: string | undefined;
    if (this.configDir && groups[group] && file) {
      try {
        const xml = readFileSync(join(this.configDir, groups[group], file + ".xml"), "utf8");
        const meta = new XMLParser({ removeNSPrefix: true }).parse(xml).MetaDataObject?.[group];
        const items = meta?.Properties?.Synonym?.item;
        const localized = (Array.isArray(items) ? items : [items]).find((item) => item?.lang === "ru");
        if (typeof localized?.content === "string") synonym = localized.content;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
    return { ...entity, synonym };
  }
}
