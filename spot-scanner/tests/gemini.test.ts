import { afterEach, describe, expect, it, vi } from "vitest";
import { createGeminiClient } from "@/lib/ai/gemini";
import { resolveAi } from "@/lib/ai/provider";
import { parseEnv } from "@/lib/env";

afterEach(() => vi.unstubAllGlobals());
const req = { model: "m", system: "sys", userText: "hi", imagePng: Buffer.from("x"), maxTokens: 1500 };

describe("gemini client", () => {
  it("sends key in header, image + text, and maps the reply", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "{\"a\":1}" }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 3 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const r = await createGeminiClient("KEY").complete(req);
    expect(r).toEqual({ text: "{\"a\":1}", tokensIn: 10, tokensOut: 8 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/models/m:generateContent");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("KEY");
    const body = JSON.parse(init.body as string);
    expect(body.contents[0].parts[0].inlineData.mimeType).toBe("image/png");
  });
  it("throws a readable error on HTTP failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 })));
    await expect(createGeminiClient("K").complete(req)).rejects.toThrow(/429.*quota/);
  });
});

describe("resolveAi", () => {
  const base = { DATABASE_URL: "x" };
  it("returns null with no config", () => expect(resolveAi(parseEnv(base))).toBeNull());
  it("uses gemini when only gemini is set", () =>
    expect(resolveAi(parseEnv({ ...base, GEMINI_API_KEY: "k", GEMINI_MODEL: "g" }))?.provider).toBe("gemini"));
  it("prefers anthropic unless AI_PROVIDER=gemini", () => {
    const e = { ...base, ANTHROPIC_API_KEY: "a", ANTHROPIC_MODEL: "m", GEMINI_API_KEY: "k", GEMINI_MODEL: "g" };
    expect(resolveAi(parseEnv(e))?.provider).toBe("anthropic");
    expect(resolveAi(parseEnv({ ...e, AI_PROVIDER: "gemini" }))?.provider).toBe("gemini");
  });
  it("requires the model too", () => expect(resolveAi(parseEnv({ ...base, GEMINI_API_KEY: "k" }))).toBeNull());
});
