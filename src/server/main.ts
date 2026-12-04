import { configuration } from "./config.ts";
import { buildApp } from "./app.ts";

const config = configuration();
const app = await buildApp(config);
const host = process.env.APP_BIND || "127.0.0.1";
if (!["127.0.0.1", "::1", "localhost"].includes(host) && !config.origin.startsWith("https://")) {
  throw new Error("Для сетевого размещения задайте HTTPS-адрес обратного прокси.");
}
const port = Number(process.env.PORT || new URL(config.origin).port || 4317);
await app.listen({ host, port });
console.log("Ассистент 1С запущен: " + config.origin);
for (const event of ["SIGTERM", "SIGINT"])
  process.once(event, () => {
    void app.close();
  });
