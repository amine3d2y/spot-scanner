import { describe, expect, it } from "vitest";
import { parseEnv } from "@/lib/env";

describe("parseEnv", () => {
  it("applies defaults", () => {
    const e = parseEnv({ DATABASE_URL: "postgres://x" });
    expect(e.BINANCE_BASE_URL).toBe("https://api.binance.com");
    expect(e.WORKER_ENABLED).toBe(true);
    expect(e.PROMPT_VERSION).toBe("v2");
  });
  it("keeps v1 selectable", () => {
    expect(parseEnv({ DATABASE_URL: "x", PROMPT_VERSION: "v1" }).PROMPT_VERSION).toBe("v1");
  });
  it("parses booleans", () => {
    expect(parseEnv({ DATABASE_URL: "x", WORKER_ENABLED: "false" }).WORKER_ENABLED).toBe(false);
  });
  it("throws without DATABASE_URL", () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });
});
