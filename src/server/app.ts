import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { importSPKI, jwtVerify } from "jose";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createReader, OnecHttpError } from "../onec/reader.ts";
import { Schema } from "../onec/schema.ts";
import { submitMessage } from "../chat/submit-message.ts";
import { messageInputSchema } from "../contracts/messages.ts";
import { answer } from "../agent/answer.ts";
import type { runHarness } from "../agent/harness.ts";
import { currentRules } from "../knowledge/rules.ts";
import { Store } from "./store.ts";
import { Sessions, loadAccounts } from "./accounts.ts";
import { AppError } from "../errors.ts";
import type { Config } from "./config.ts";
import { workspace } from "../files/workspace.ts";

const loginInput = {
  type: "object",
  additionalProperties: false,
  required: ["username", "password"],
  properties: {
    username: { type: "string", minLength: 1, maxLength: 256 },
    password: { type: "string", minLength: 1, maxLength: 4096 },
  },
};
const uiErrors: Record<string, string> = {
  unauthenticated: "Войдите в свою учётную запись 1С.",
  chat_not_found: "Диалог не найден.",
  invalid_message: "Проверьте текст сообщения.",
  invalid_response: "Не удалось проверить ответ агента.",
};

export async function buildApp(
  config: Config,
  dependencies: { send?: typeof fetch; runModel?: typeof runHarness } = {},
) {
  const app = Fastify({
    logger: false,
    bodyLimit: 196608,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });
  await app.register(cookie);
  const store = new Store(join(config.dir, "chats.sqlite"));
  const sessions = new Sessions(() => loadAccounts(config.accountsFile));
  const reader = createReader(config.publication, undefined, dependencies.send, config.trustedHttpOrigin);
  const schemaCache = new Map<string, Schema>();
  const bySession = new WeakMap<object, Schema>();
  const loginAttempts = new Map<string, { count: number; until: number }>();
  const published = join(config.dir, "company.json");
  const web = fileURLToPath(new URL("../../web/", import.meta.url));
  const cookieName = new URL(config.origin).protocol === "https:" ? "__Host-onec_session" : "onec_session";
  const cookieOptions = {
    httpOnly: true,
    secure: config.origin.startsWith("https:"),
    sameSite: "lax" as const,
    path: "/",
  };
  const key = config.crm && (await importSPKI(config.crm.publicKey, "RS256"));
  let challengeConfirmed = false;
  const timer = setInterval(() => {
    try {
      sessions.sweep();
    } catch {
      sessions.close();
    }
    for (const [k, v] of loginAttempts) if (v.until <= Date.now()) loginAttempts.delete(k);
  }, 30000).unref();
  app.addHook("onListen", async () => {
    store.recover();
  });
  app.addHook("onClose", async () => {
    clearInterval(timer);
    sessions.close();
    store.db.close();
  });

  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "same-origin")
      .header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'",
      );
    if (req.headers.host !== new URL(config.origin).host)
      throw new AppError(403, "invalid_host", "Недопустимый адрес приложения.");
    if (
      !["GET", "HEAD"].includes(req.method) &&
      ((req.headers.origin && req.headers.origin !== config.origin) ||
        req.headers["sec-fetch-site"] === "cross-site")
    ) {
      throw new AppError(403, "invalid_origin", "Источник запроса не совпадает с адресом приложения.");
    }
  });

  app.setErrorHandler((error: Error & { validation?: unknown; statusCode?: number }, _req, reply) => {
    if (error instanceof AppError) {
      if (error.code === "in_progress") reply.header("Retry-After", "2");
      return reply.code(error.status).send({ error: error.code, message: error.message });
    }
    if (error instanceof OnecHttpError && error.status === 401) {
      return reply
        .code(401)
        .send({
          error: "onec_login_required",
          message: "1С отклонила учётные данные. Проверьте логин и пароль.",
        });
    }
    if (
      error.validation ||
      error.statusCode === 400 ||
      error.statusCode === 415 ||
      error.statusCode === 413
    ) {
      return reply
        .code(error.statusCode || 400)
        .send({ error: "invalid_input", message: "Проверьте поля и формат запроса." });
    }
    return reply
      .code(503)
      .send({
        error: "source_unavailable",
        message: "Не удалось получить ответ от источника. Можно повторить запрос.",
      });
  });

  app.get("/health", async () => ({ status: "ok" }));
  app.get("/v1/session", async (req) => {
    const session = sessions.require(req.cookies[cookieName], true);
    return { user: { name: session.login }, connected: Boolean(session.credentials) };
  });

  app.post<{ Body: { username: string; password: string } }>(
    "/v1/session",
    { schema: { body: loginInput } },
    async (req, reply) => {
      const { username, password } = req.body;
      const client = req.ip;
      const attempt = loginAttempts.get(client);
      if (attempt && attempt.until > Date.now() && attempt.count >= 12)
        throw new AppError(429, "login_busy", "Слишком много попыток. Повторите вход через минуту.");
      loginAttempts.set(client, {
        count: attempt && attempt.until > Date.now() ? attempt.count + 1 : 1,
        until: attempt && attempt.until > Date.now() ? attempt.until : Date.now() + 60000,
      });
      const account = sessions.accounts().find((a) => a.login === username && !a.disabled);
      if (!account)
        throw new AppError(401, "invalid_account", "Проверьте логин и доступ к ассистенту у администратора.");
      const prior = sessions.get(req.cookies[cookieName]);
      if (prior && !prior.credentials && prior.owner !== account.id)
        throw new AppError(403, "binding_mismatch", "Учётная запись не соответствует сотруднику CRM.");
      if (!challengeConfirmed) {
        try {
          await reader.metadata(undefined, AbortSignal.timeout(20000));
        } catch (e) {
          if (e instanceof OnecHttpError && e.status === 401) challengeConfirmed = true;
          else throw e;
        }
        if (!challengeConfirmed)
          throw new AppError(
            503,
            "publication_auth",
            "Для публикации требуется включить обязательный вход в 1С.",
          );
      }
      const credentials = { username, password };
      const xml = await reader.metadata(credentials, AbortSignal.timeout(60000));
      const hash = createHash("sha256").update(xml).digest("hex");
      let schema = schemaCache.get(hash);
      if (!schema) {
        schema = new Schema(xml, config.configDir);
        if (schemaCache.size >= 3) schemaCache.delete(schemaCache.keys().next().value!);
        schemaCache.set(hash, schema);
        const snapshot = join(config.dir, "publication-schema.json");
        writeFileSync(
          snapshot + ".tmp",
          JSON.stringify({ entities: [...schema.entities], balances: [...schema.balances] }),
          { mode: 0o600 },
        );
        renameSync(snapshot + ".tmp", snapshot);
      }
      currentRules(published, config.rulesDir, schema);
      loginAttempts.delete(client);
      sessions.revoke(req.cookies[cookieName]);
      const session = sessions.create(account, credentials);
      bySession.set(session, schema);
      reply.setCookie(cookieName, session.id, cookieOptions);
      return { user: { name: account.login }, connected: true };
    },
  );

  app.post<{ Body: { assertion: string } }>(
    "/v1/session/exchange",
    {
      schema: {
        body: {
          type: "object",
          required: ["assertion"],
          additionalProperties: false,
          properties: { assertion: { type: "string", maxLength: 20000 } },
        },
      },
    },
    async (req, reply) => {
      if (!config.crm || !key)
        throw new AppError(503, "crm_unconfigured", "Администратор ещё не подключил вход из CRM.");
      const { payload } = await jwtVerify(req.body.assertion, key, {
        issuer: config.crm.issuer,
        audience: config.crm.audience,
        algorithms: ["RS256"],
        requiredClaims: ["sub", "exp", "jti", "iat"],
        maxTokenAge: "2m",
      }).catch(() => {
        throw new AppError(401, "invalid_assertion", "Подтверждение CRM недействительно.");
      });
      const account = sessions.accounts().find((a) => a.crmSubject === payload.sub && !a.disabled);
      if (
        !account ||
        !payload.jti ||
        !payload.exp ||
        !store.redeem(config.crm.issuer, payload.jti, payload.exp)
      ) {
        throw new AppError(401, "invalid_assertion", "Подтверждение CRM недействительно или не привязано.");
      }
      const old = sessions.get(req.cookies[cookieName]);
      const credentials = old?.owner === account.id ? old.credentials : undefined;
      const schema = old && bySession.get(old);
      sessions.revoke(old?.id);
      const session = sessions.create(account, credentials);
      if (schema && credentials) bySession.set(session, schema);
      reply.setCookie(cookieName, session.id, cookieOptions);
      return { user: { name: account.login }, connected: Boolean(credentials) };
    },
  );

  app.delete("/v1/session", async (req, reply) => {
    sessions.revoke(req.cookies[cookieName]);
    reply.clearCookie(cookieName, cookieOptions);
    return reply.code(204).send();
  });
  app.get("/v1/chats", async (req) => ({
    chats: store.chats(sessions.require(req.cookies[cookieName], true).owner),
  }));
  app.post("/v1/chats", async (req, reply) => {
    if (
      req.body !== undefined &&
      req.body !== null &&
      (typeof req.body !== "object" || Array.isArray(req.body) || Object.keys(req.body).length)
    )
      throw new AppError(400, "invalid_chat", "Для создания диалога тело запроса должно быть пустым.");
    return reply.code(201).send(store.createChat(sessions.require(req.cookies[cookieName], true).owner));
  });
  app.get<{ Params: { chatId: string } }>("/v1/chats/:chatId/messages", async (req) => {
    const owner = sessions.require(req.cookies[cookieName], true).owner;
    if (!store.chat(owner, req.params.chatId))
      throw new AppError(404, "chat_not_found", uiErrors.chat_not_found);
    return { messages: store.history(owner, req.params.chatId) };
  });

  app.post<{ Params: { chatId: string } }>(
    "/v1/chats/:chatId/messages",
    { schema: { body: messageInputSchema } },
    async (req, reply) => {
      const sid = req.cookies[cookieName];
      const access = () => sessions.require(sid);
      const s = sessions.require(sid, true);
      const response = await submitMessage(req.params.chatId, req.body, {
        sessionOwner: async () => sessions.get(sid)?.owner ?? null,
        ownsChat: async (owner, chat) => Boolean(store.chat(owner, chat)),
        async submit(owner, chat, input) {
          const credentials = s.credentials;
          const schema = bySession.get(s);
          if (!credentials || !schema)
            throw new AppError(401, "onec_login_required", "Войдите в 1С для чтения данных.");
          const existing = store.begin(owner, chat, input);
          if (existing) return existing;
          try {
            const history = store.history(owner, chat).filter((m) => m.state === "done");
            const result = await answer(
              config.model,
              {
                question: input.text,
                history,
                schema,
                credentials,
                reader,
                edition: currentRules(published, config.rulesDir),
                files: workspace(join(config.dir, "users"), owner, chat, access),
                authorize: access,
                signal: AbortSignal.any([s.abort.signal, AbortSignal.timeout(180000)]),
              },
              dependencies.runModel,
            );
            access();
            const output = { ...result, requestId: input.requestId, messageId: randomUUID() };
            store.finish(chat, output);
            return output;
          } catch (e) {
            store.interrupt(chat, input.requestId);
            if (e instanceof OnecHttpError && e.status === 401) sessions.revoke(sid);
            throw e;
          }
        },
      });
      if (response.status !== 200 && "error" in response.body) {
        return reply
          .code(response.status)
          .send({ ...response.body, message: uiErrors[String(response.body.error)] });
      }
      return reply.code(response.status).send(response.body);
    },
  );

  const assets = [
    ["/", "text/html; charset=utf-8", join(web, "index.html")],
    ["/app.js", "text/javascript; charset=utf-8", join(web, "app.js")],
    ["/app.css", "text/css; charset=utf-8", join(web, "app.css")],
    ["/favicon.svg", "image/svg+xml", join(web, "favicon.svg")],
    [
      "/vendor/deep-chat.js",
      "text/javascript; charset=utf-8",
      fileURLToPath(new URL("deepChat.bundle.js", import.meta.resolve("deep-chat"))),
    ],
    [
      "/fonts/inter-cyrillic.woff2",
      "font/woff2",
      fileURLToPath(import.meta.resolve("@fontsource-variable/inter/files/inter-cyrillic-wght-normal.woff2")),
    ],
    [
      "/fonts/inter-latin.woff2",
      "font/woff2",
      fileURLToPath(import.meta.resolve("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2")),
    ],
  ];
  for (const [route, type, file] of assets) {
    const bytes = readFileSync(file);
    app.get(route, async (_req, reply) => reply.type(type).send(bytes));
  }
  return app;
}
