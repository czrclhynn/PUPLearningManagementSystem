export type TrustProxy = boolean | string;

function readTrustProxy(value: string | undefined): TrustProxy {
  const setting = value?.trim();
  if (!setting) return "127.0.0.1"; // Loopback only: honour X-Forwarded-For from the local Vite proxy.
  if (setting === "true") return true;
  if (setting === "false") return false;
  return setting; // Comma-separated addresses or CIDR ranges.
}

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const port = Number(env.API_PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("API_PORT must be an integer between 1 and 65535");
  }
  return {
    host: env.API_HOST ?? "127.0.0.1",
    port,
    trustProxy: readTrustProxy(env.API_TRUST_PROXY),
  };
}
