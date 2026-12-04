import type { Entity } from "./schema.ts";

export interface Filter {
  field: string;
  op: string;
  value: string;
}
export interface ReadPlan {
  entity: string;
  fields: string[];
  filters?: Filter[];
  sort?: string;
  descending?: boolean;
  take?: number;
  skip?: number;
}
const numeric = new Set([
  "Edm.Decimal",
  "Edm.Int16",
  "Edm.Int32",
  "Edm.Int64",
  "Edm.Double",
  "Edm.Single",
  "Edm.Byte",
]);
const comparisons = new Set(["eq", "ne", "gt", "lt", "ge", "le"]);
const textOps = new Set(["contains", "startswith", "endswith"]);
function quoted(text: string) {
  return "'" + text.replaceAll("'", "''") + "'";
}

export function condition(entity: Entity, filter: Filter): string {
  const { field, op, value } = filter;
  if (!Object.hasOwn(entity.fields, field)) throw new Error("Поле отбора отсутствует в схеме: " + field);
  const type = entity.fields[field];
  if (textOps.has(op) && type === "Edm.String") {
    return op === "contains"
      ? "substringof(" + quoted(value) + "," + field + ")"
      : op + "(" + field + "," + quoted(value) + ")";
  }
  if (!comparisons.has(op)) throw new Error("Условие несовместимо с типом поля.");
  let literal: string;
  if (type === "Edm.Guid" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value))
    literal = "guid" + quoted(value);
  else if (
    type === "Edm.DateTime" &&
    /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d)?$/.test(value) &&
    Number.isFinite(Date.parse(value))
  )
    literal = "datetime" + quoted(value.includes("T") ? value : value + "T00:00:00");
  else if (numeric.has(type) && /^-?\d+(?:\.\d+)?$/.test(value)) literal = value;
  else if (type === "Edm.Boolean" && ["true", "false"].includes(value)) literal = value;
  else if (type === "Edm.String" || type.startsWith("StandardODATA.")) literal = quoted(value);
  else throw new Error("Значение не соответствует типу " + type);
  return field + " " + op + " " + literal;
}

export function queryFor(entity: Entity, plan: ReadPlan, required: Filter[] = []) {
  if (!plan.fields.length || !plan.fields.every((f) => Object.hasOwn(entity.fields, f)))
    throw new Error("Укажите опубликованные поля из describe_entity.");
  const sort = plan.sort;
  if (sort && !Object.hasOwn(entity.fields, sort)) throw new Error("Поле сортировки отсутствует в схеме.");
  const take = plan.take ?? 5;
  if (
    !Number.isInteger(take) ||
    take < 1 ||
    take > 50 ||
    !Number.isSafeInteger(plan.skip ?? 0) ||
    (plan.skip ?? 0) < 0
  )
    throw new Error("Неверные параметры страницы.");
  const order = [...new Set([...(sort ? [sort] : []), ...entity.keys])];
  const query: Record<string, string> = {
    $select: [...new Set(plan.fields)].join(","),
    $top: String(take + 1),
  };
  if (order.length)
    query.$orderby = order.map((k) => k + (k === sort && plan.descending ? " desc" : "")).join(",");
  if (plan.skip) query.$skip = String(plan.skip);
  const conditions = [...required, ...(plan.filters ?? [])].map((f) => condition(entity, f));
  if (conditions.length) query.$filter = conditions.join(" and ");
  return query;
}
