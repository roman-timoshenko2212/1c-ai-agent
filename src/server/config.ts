import { resolve } from "node:path";
import { mkdirSync } from "node:fs";
import type { ModelConfig } from "../agent/harness.ts";

export interface Config {
  origin: string;
  publication: string;
  trustedHttpOrigin?: string;
  dir: string;
  accountsFile: string;
  rulesDir: string;
  configDir?: string;
  model: ModelConfig;
  crm?: { issuer: string; audience: string; publicKey: string };
}

export function configuration(env = process.env): Config {
  function requireValue(name: string) {
    if (!env[name]?.trim()) throw new Error("Заполните серверную переменную " + name);
    return env[name]!;
  }
  const dir = resolve(env.APP_DATA_DIR || "runtime");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const origin = new URL(env.APP_ORIGIN || "http://127.0.0.1:4317");
  if (origin.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) {
    throw new Error("Для внешнего доступа нужен HTTPS на обратном прокси.");
  }
  const crm = env.CRM_ISSUER
    ? {
        issuer: requireValue("CRM_ISSUER"),
        audience: requireValue("CRM_AUDIENCE"),
        publicKey: requireValue("CRM_PUBLIC_KEY").replaceAll("\\n", "\n"),
      }
    : undefined;
  return {
    origin: origin.origin,
    publication: requireValue("ONEC_PUBLICATION"),
    trustedHttpOrigin: env.ONEC_TRUSTED_HTTP_ORIGIN,
    dir,
    accountsFile: resolve(dir, "accounts.json"),
    rulesDir: resolve(env.COMPANY_RULES_DIR || "knowledge/company"),
    configDir: env.ONEC_CONFIG_DIR,
    crm,
    model: {
      key: requireValue("OPENROUTER_API_KEY"),
      model: requireValue("OPENROUTER_MODEL"),
      workRoot: resolve(dir, "harness"),
    },
  };
}
