import { describe, expect, it } from "vitest";
import { readConfig } from "./config.js";

describe("API configuration", () => {
  it("uses safe local defaults and rejects invalid ports", () => {
    expect(readConfig({})).toEqual({ host: "127.0.0.1", port: 3001, trustProxy: "127.0.0.1" });
    expect(() => readConfig({ API_PORT: "not-a-port" })).toThrow(/API_PORT/);
    expect(() => readConfig({ API_PORT: "70000" })).toThrow(/API_PORT/);
  });

  it("parses API_TRUST_PROXY into a boolean, an address list, or the loopback default", () => {
    expect(readConfig({ API_TRUST_PROXY: "true" }).trustProxy).toBe(true);
    expect(readConfig({ API_TRUST_PROXY: "false" }).trustProxy).toBe(false);
    expect(readConfig({ API_TRUST_PROXY: "10.0.0.0/8,192.168.1.5" }).trustProxy).toBe(
      "10.0.0.0/8,192.168.1.5",
    );
    expect(readConfig({ API_TRUST_PROXY: "  loopback  " }).trustProxy).toBe("loopback");
    expect(readConfig({ API_TRUST_PROXY: "" }).trustProxy).toBe("127.0.0.1");
    expect(readConfig({ API_TRUST_PROXY: "   " }).trustProxy).toBe("127.0.0.1");
  });
});
