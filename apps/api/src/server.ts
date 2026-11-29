import { createApp } from "./app.js";
import { readConfig } from "./config.js";
import { createPool, loadDatabaseEnv } from "./database.js";
import { checkAppUrl } from "./mail.js";

loadDatabaseEnv();
checkAppUrl();
const pool = createPool();
const { trustProxy, ...listenOptions } = readConfig();
if (trustProxy === true) {
  console.warn(
    "API_TRUST_PROXY=true trusts client-supplied X-Forwarded-For, so clients can spoof their IP and evade rate limits. List specific proxy addresses instead.",
  );
}
const app = createApp(
  pool,
  process.env.SESSION_COOKIE_SECURE === "true" || process.env.NODE_ENV === "production",
  trustProxy,
);
app.addHook("onClose", async () => pool.end());
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close());
}

try {
  console.log(`LMS API listening at ${await app.listen(listenOptions)}`);
} catch (error) {
  console.error("Could not start the LMS API.", (error as NodeJS.ErrnoException).code ?? "");
  await app.close();
  process.exitCode = 1;
}
