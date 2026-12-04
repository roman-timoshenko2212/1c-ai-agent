import { existsSync, readFileSync } from "node:fs";
import { Ajv } from "ajv";
import { randomBytes } from "node:crypto";
import type { Credentials } from "../onec/reader.ts";
import { AppError } from "../errors.ts";

export interface Account {
  id: string;
  login: string;
  crmSubject?: string;
  disabled?: boolean;
}
const accountList = new Ajv().compile<Account[]>({
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "login"],
    properties: {
      id: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,80}$" },
      login: { type: "string", minLength: 1 },
      crmSubject: { type: "string", minLength: 1 },
      disabled: { type: "boolean" },
    },
  },
});

export function loadAccounts(path: string) {
  if (!existsSync(path)) return [];
  const values: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  if (!accountList(values)) throw new Error("Invalid account bindings");
  for (const key of ["id", "login", "crmSubject"] as const) {
    const keys = values.map((v) => v[key]).filter(Boolean);
    if (new Set(keys).size !== keys.length) throw new Error("Duplicate account binding");
  }
  return values;
}

export interface Session {
  id: string;
  owner: string;
  login: string;
  credentials?: Credentials;
  expires: number;
  touched: number;
  abort: AbortController;
}

export class Sessions {
  private entries = new Map<string, Session>();
  readonly accounts: () => Account[];
  constructor(accounts: () => Account[]) {
    this.accounts = accounts;
  }

  create(account: Account, credentials?: Credentials) {
    const now = Date.now();
    const session = {
      id: randomBytes(32).toString("base64url"),
      owner: account.id,
      login: account.login,
      credentials,
      expires: now + 8 * 3600000,
      touched: now,
      abort: new AbortController(),
    };
    this.entries.set(session.id, session);
    return session;
  }

  get(id?: string, touch = false): Session | undefined {
    const s = id && this.entries.get(id);
    if (!s) return;
    if (
      s.expires <= Date.now() ||
      s.touched + 3600000 <= Date.now() ||
      !this.accounts().some((a) => a.id === s.owner && a.login === s.login && !a.disabled)
    ) {
      this.revoke(s.id);
      return;
    }
    if (touch) s.touched = Date.now();
    return s;
  }

  require(id?: string, touch = false) {
    const s = this.get(id, touch);
    if (!s) throw new AppError(401, "unauthenticated", "Войдите в свою учётную запись 1С.");
    return s;
  }

  revoke(id?: string) {
    if (!id) return;
    const s = this.entries.get(id);
    if (!s) return;
    this.entries.delete(id);
    s.credentials = undefined;
    s.abort.abort();
  }

  sweep() {
    for (const id of this.entries.keys()) this.get(id);
  }
  close() {
    for (const id of this.entries.keys()) this.revoke(id);
  }
}
