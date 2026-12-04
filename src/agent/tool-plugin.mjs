import { specs } from "./tool-specs.mjs";

export const name = "onec-company-tools";
export const inject = ["tools"];

export function apply(ctx) {
  const permitted = new Set(specs.map((spec) => spec.name));
  ctx.tools.guard((call) => (permitted.has(call.name) ? undefined : "Инструмент вне профиля 1С."));
  for (const spec of specs) {
    ctx.tools.register({
      ...spec,
      output: { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] },
      async execute(args, exec) {
        const response = await fetch(process.env.ONEC_TOOL_BRIDGE, {
          method: "POST",
          headers: {
            authorization: "Bearer " + process.env.ONEC_TOOL_GRANT,
            "content-type": "application/json",
          },
          body: JSON.stringify({ tool: spec.name, args }),
          signal: exec.signal,
          redirect: "error",
        });
        if (!response.ok) throw new Error("Сеанс инструмента завершён.");
        return response.text();
      },
    });
  }
}
