import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { MessageInput, MessageOutput } from "../contracts/messages.ts";
import { AppError } from "../errors.ts";

export interface Turn {
  request_id: string;
  question: string;
  created_at: string;
  state: string;
  reply_id: string | null;
  reply: string | null;
  outcome: MessageOutput["outcome"] | null;
  replied_at: string | null;
}

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL,
        updated TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS owner_chats ON chats(owner, updated DESC);
      CREATE TABLE IF NOT EXISTS turns (
        chat TEXT NOT NULL REFERENCES chats(id), request_id TEXT NOT NULL,
        question TEXT NOT NULL, created_at TEXT NOT NULL,
        state TEXT NOT NULL, reply_id TEXT, reply TEXT, outcome TEXT, replied_at TEXT,
        PRIMARY KEY(chat, request_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_turn ON turns(chat) WHERE state='running';
      CREATE TABLE IF NOT EXISTS redeemed (issuer TEXT, jti TEXT, expiry INTEGER NOT NULL, PRIMARY KEY(issuer,jti));
    `);
  }

  recover() {
    this.db.exec("UPDATE turns SET state='interrupted' WHERE state='running'");
  }

  chat(owner: string, chat: string) {
    return this.db.prepare("SELECT id, title FROM chats WHERE owner=? AND id=?").get(owner, chat);
  }

  chats(owner: string) {
    return this.db
      .prepare(
        "SELECT id AS chatId,title,updated AS updatedAt FROM chats WHERE owner=? ORDER BY updated DESC,rowid DESC",
      )
      .all(owner);
  }

  createChat(owner: string) {
    const chatId = randomUUID();
    this.db
      .prepare("INSERT INTO chats VALUES(?,?,?,?)")
      .run(chatId, owner, "Новый диалог", new Date().toISOString());
    return { chatId };
  }

  history(owner: string, chat: string) {
    const rows = this.db
      .prepare(
        "SELECT t.* FROM turns t JOIN chats c ON c.id=t.chat WHERE c.owner=? AND c.id=? ORDER BY t.rowid",
      )
      .all(owner, chat) as unknown as Turn[];
    return rows.flatMap((t) => {
      const question = {
        role: "user",
        text: t.question,
        time: t.created_at,
        requestId: t.request_id,
        state: t.state,
      };
      if (t.state !== "done") return [question];
      return [
        question,
        { role: "assistant", text: t.reply!, time: t.replied_at!, requestId: t.request_id, state: t.state },
      ];
    });
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  begin(owner: string, chat: string, input: MessageInput): MessageOutput | null {
    return this.transaction(() => {
      if (!this.chat(owner, chat)) throw new AppError(404, "chat_not_found", "Диалог не найден.");
      const prior = this.db
        .prepare("SELECT * FROM turns WHERE chat=? AND request_id=?")
        .get(chat, input.requestId) as unknown as Turn | undefined;
      if (prior && prior.question !== input.text)
        throw new AppError(
          409,
          "request_conflict",
          "Этот идентификатор уже использован для другого сообщения.",
        );
      if (prior?.state === "done")
        return {
          requestId: input.requestId,
          messageId: prior.reply_id!,
          text: prior.reply!,
          outcome: prior.outcome!,
        };
      if (this.db.prepare("SELECT 1 FROM turns WHERE chat=? AND state='running'").get(chat)) {
        throw new AppError(409, "in_progress", "В этом диалоге ещё готовится ответ.");
      }
      const now = new Date().toISOString();
      if (prior) {
        this.db
          .prepare("UPDATE turns SET state='running' WHERE chat=? AND request_id=?")
          .run(chat, input.requestId);
      } else {
        this.db
          .prepare("INSERT INTO turns(chat,request_id,question,created_at,state) VALUES(?,?,?,?,'running')")
          .run(chat, input.requestId, input.text, now);
      }
      this.db
        .prepare(
          "UPDATE chats SET updated=?,title=CASE WHEN title='Новый диалог' THEN ? ELSE title END WHERE id=?",
        )
        .run(now, input.text.trim().slice(0, 72), chat);
      return null;
    });
  }

  finish(chat: string, output: MessageOutput) {
    this.transaction(() => {
      const now = new Date().toISOString();
      const saved = this.db
        .prepare(
          "UPDATE turns SET state='done',reply_id=?,reply=?,outcome=?,replied_at=? WHERE chat=? AND request_id=? AND state='running'",
        )
        .run(output.messageId, output.text, output.outcome, now, chat, output.requestId);
      if (!saved.changes) throw new Error("Turn is no longer active");
      this.db.prepare("UPDATE chats SET updated=? WHERE id=?").run(now, chat);
    });
  }

  interrupt(chat: string, request: string) {
    this.db
      .prepare("UPDATE turns SET state='interrupted' WHERE chat=? AND request_id=? AND state='running'")
      .run(chat, request);
  }

  redeem(issuer: string, jti: string, expires: number) {
    this.db.prepare("DELETE FROM redeemed WHERE expiry < ?").run(Math.floor(Date.now() / 1000));
    const result = this.db.prepare("INSERT OR IGNORE INTO redeemed VALUES(?,?,?)").run(issuer, jti, expires);
    return result.changes === 1;
  }
}
