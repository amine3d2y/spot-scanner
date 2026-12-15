import type { AiClient } from "./analyze";

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
}

/** Google Gemini via the public REST API (no extra dependency). Same AiClient seam as Anthropic. */
export function createGeminiClient(apiKey: string, baseUrl = "https://generativelanguage.googleapis.com"): AiClient {
  return {
    async complete(r) {
      const res = await fetch(`${baseUrl}/v1beta/models/${encodeURIComponent(r.model)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: r.system }] },
          contents: [{
            role: "user",
            parts: [
              { inlineData: { mimeType: "image/png", data: r.imagePng.toString("base64") } },
              { text: r.userText },
            ],
          }],
          generationConfig: {
            // Gemini "thinking" models count internal reasoning against this limit, so leave headroom.
            maxOutputTokens: Math.max(r.maxTokens, 4096),
            responseMimeType: "application/json",
            temperature: 0.2,
          },
        }),
      });
      const raw = await res.text();
      let data: GeminiResponse;
      try { data = JSON.parse(raw) as GeminiResponse; } catch { throw new Error(`Gemini HTTP ${res.status}: ${raw.slice(0, 200)}`); }
      if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${data.error?.message ?? raw.slice(0, 200)}`);
      if (data.promptFeedback?.blockReason) throw new Error(`Gemini blocked the prompt: ${data.promptFeedback.blockReason}`);
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const text = parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("");
      const u = data.usageMetadata ?? {};
      return { text, tokensIn: u.promptTokenCount ?? 0, tokensOut: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
    },
  };
}
