export interface TelegramOptions { token: string; chatId: string; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; timeoutMs?: number }

/**
 * Plain-text sendMessage (no parse_mode, so nothing needs escaping). One retry on network error or 429
 * (honouring retry_after). Never throws: a failed notification must not break a scan.
 */
export async function sendTelegram(text: string, o: TelegramOptions): Promise<boolean> {
  const f = o.fetchImpl ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const url = `https://api.telegram.org/bot${o.token}/sendMessage`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await f(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: o.chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
        signal: AbortSignal.timeout(o.timeoutMs ?? 8000),
      });
      if (res.ok) return true;
      if (res.status === 429 && attempt === 0) {
        const body = (await res.json().catch(() => null)) as { parameters?: { retry_after?: number } } | null;
        await sleep(Math.min((body?.parameters?.retry_after ?? 2) * 1000, 30_000));
        continue;
      }
      return false; // 4xx (bad token/chat) will not succeed on retry
    } catch {
      if (attempt === 0) await sleep(1000);
    }
  }
  return false;
}
