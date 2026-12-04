import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { DeepSeekHarness, validatedSessionEvent } from "@deepseek-ai/dsh-sdk-client";
import { stringify } from "yaml";

export interface ModelConfig {
  key: string;
  model: string;
  workRoot: string;
}
export interface HarnessTurn {
  prompt: string;
  system: string;
  signal: AbortSignal;
  tool: (name: string, args: unknown) => Promise<unknown>;
}

async function toolBridge(turn: HarnessTurn) {
  const grant = randomBytes(32).toString("base64url");
  const server = createServer(async (req, res) => {
    if (
      req.method !== "POST" ||
      req.url !== "/" ||
      turn.signal.aborted ||
      req.headers.authorization !== "Bearer " + grant
    ) {
      res.writeHead(403).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 128 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const { tool, args } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      turn.signal.throwIfAborted();
      const result = await turn.tool(tool, args);
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify(result));
    } catch {
      res.writeHead(400).end();
    }
  });
  await new Promise<void>((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local tool channel");
  return {
    url: "http://127.0.0.1:" + address.port + "/",
    grant,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

export async function runHarness(config: ModelConfig, turn: HarnessTurn) {
  turn.signal.throwIfAborted();
  await mkdir(config.workRoot, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(config.workRoot, "turn-"));
  const home = join(dir, "dsh");
  const workspace = join(dir, "work");
  let runtime: DeepSeekHarness | undefined;
  let bridge: Awaited<ReturnType<typeof toolBridge>> | undefined;
  let closing: Promise<unknown> | undefined;
  const closeRuntime = () => (closing ??= runtime?.close().catch(() => undefined));
  const onAbort = () => {
    void closeRuntime();
  };
  try {
    await Promise.all([mkdir(home), mkdir(workspace)]);
    bridge = await toolBridge(turn);
    const env: NodeJS.ProcessEnv = {};
    for (const key of ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "LANG"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      DSH_SYSTEM_PROMPT: turn.system,
      OPENROUTER_API_KEY: config.key,
      ONEC_TOOL_BRIDGE: bridge.url,
      ONEC_TOOL_GRANT: bridge.grant,
    });
    const patches = join(dir, "profile.yml");
    const disabled = [
      "persistent-bash",
      "persistent-pwsh",
      "tool-fs",
      "tool-working-directory",
      "mcp-resources",
      "terminal-bash",
      "terminal-pwsh",
      "llm-deepseek",
      "llm-retry",
      "sessions",
      "session-checkpoint-policy",
    ];
    const plugin = join(dir, "tool-plugin.mjs");
    await Promise.all([
      copyFile(new URL("./tool-plugin.mjs", import.meta.url), plugin),
      copyFile(new URL("./tool-specs.mjs", import.meta.url), join(dir, "tool-specs.mjs")),
      writeFile(join(dir, "package.json"), '{"private":true,"type":"module"}'),
    ]);
    // The pinned loader probes Node's module search paths for optional packages.
    const lookupPaths = new Set(
      [plugin, import.meta.url].flatMap(
        (anchor) => createRequire(anchor).resolve.paths("@deepseek-ai/dsh") ?? [],
      ),
    );
    const modules = fileURLToPath(new URL("../../node_modules/", import.meta.url));
    const readable = [
      dir,
      modules,
      ...[...lookupPaths].filter((p) => /[\\/]node_modules$/i.test(p)).map((p) => join(p, "*")),
    ];
    const permission = (flag: string, path: string) => flag + '="' + path.replaceAll("\\", "/") + '"';
    env.NODE_OPTIONS = [
      "--permission",
      "--no-global-search-paths",
      "--allow-addons",
      ...readable.map((path) => permission("--allow-fs-read", path)),
      permission("--allow-fs-write", dir),
    ].join(" ");
    env.TEMP = workspace;
    env.TMP = workspace;
    await writeFile(
      patches,
      stringify([
        ...disabled.map((id) => ({ id, disabled: true })),
        {
          insert: [
            { id: "credentials", name: "@deepseek-ai/dsh-credentials-local" },
            {
              id: "onec-provider",
              name: "@deepseek-ai/dsh-llm-pi-ai",
              config: {
                providers: {
                  "company-router": {
                    api: "openai-completions",
                    baseURL: "https://openrouter.ai/api/v1",
                    apiKeyEnv: "OPENROUTER_API_KEY",
                    models: [{ id: config.model }],
                  },
                },
              },
            },
            { id: "onec-tools", name: plugin.replaceAll("\\", "/") },
          ],
        },
      ]),
      { mode: 0o600 },
    );
    runtime = new DeepSeekHarness({
      dshHome: home,
      cwd: workspace,
      processCwd: workspace,
      env,
      profile: "sdk-minimal",
      patches: [resolve(patches)],
      provider: "company-router",
      model: config.model,
      initializeTimeoutMs: 35000,
      maxTokens: 4096,
    });
    turn.signal.addEventListener("abort", onAbort, { once: true });
    turn.signal.throwIfAborted();
    await runtime.start();
    const id = "session-" + randomUUID().replaceAll("-", "");
    const subscription = runtime.client.subscribeSessionTree(id);
    try {
      await runtime.client.prompt(id, [{ type: "text", text: turn.prompt }]);
      let finalText = "";
      let finish = "";
      for await (const note of subscription) {
        if (note.params.sessionId !== id) continue;
        if (note.method === "session.event") {
          const event = validatedSessionEvent(note.params.event);
          if (event.type === "assistant/message") {
            finalText = event.data.message.content
              .flatMap((block) => (block.type === "text" ? [block.text] : []))
              .join("");
          }
          if (event.type === "turn/end") {
            const reason = event.data.reason;
            finish = reason.kind;
            if (reason.kind === "error")
              throw new Error("OpenRouter: " + reason.error.code + " " + (reason.error.status ?? ""), {
                cause: reason.error.message,
              });
          }
        }
        if (note.method === "session.status" && note.params.status === "idle" && finish) break;
      }
      if (finish === "error" || finish === "aborted") throw new Error("Harness model turn failed");
      return finalText;
    } finally {
      subscription.close();
    }
  } finally {
    turn.signal.removeEventListener("abort", onAbort);
    bridge?.close();
    await closeRuntime();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
