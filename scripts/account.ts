import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadAccounts } from "../src/server/accounts.ts";

const [login, option, subject, ...extra] = process.argv.slice(2);
if (
  !login?.trim() ||
  login !== login.trim() ||
  login.includes(":") ||
  login.length > 256 ||
  (option !== undefined && (option !== "--crm-subject" || !subject?.trim())) ||
  extra.length
) {
  throw new Error(
    'Использование: npm run account:add -- "Логин 1С" [--crm-subject "Устойчивый идентификатор CRM"]',
  );
}
const dir = resolve(process.env.APP_DATA_DIR || "runtime");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const file = join(dir, "accounts.json");
const lock = file + ".lock";
const fd = openSync(lock, "wx", 0o600);
const tmp = file + "." + randomUUID();
try {
  const accounts = existsSync(file) ? loadAccounts(file) : [];
  const existing = accounts.find((a) => a.login === login);
  if (existing?.disabled) throw new Error("Привязка отключена. Проверьте владельца до повторной активации.");
  if (subject && accounts.some((a) => a.crmSubject === subject && a.login !== login))
    throw new Error("Этот идентификатор CRM уже привязан.");
  if (existing?.crmSubject && subject && existing.crmSubject !== subject)
    throw new Error("У сотрудника уже есть другая привязка CRM.");
  const account = existing ?? { id: randomUUID(), login };
  if (subject) account.crmSubject = subject;
  if (!existing) accounts.push(account);
  writeFileSync(tmp, JSON.stringify(accounts, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  loadAccounts(tmp);
  renameSync(tmp, file);
  console.log("Привязка сотрудника готова.");
} finally {
  closeSync(fd);
  if (existsSync(tmp)) unlinkSync(tmp);
  unlinkSync(lock);
}
