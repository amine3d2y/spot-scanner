import { BinanceClient } from "./client";
import { getEnv } from "../env";

let shared: BinanceClient | null = null;
/** One shared client per process => shared cache, shared rate-limit state. */
export function getBinance(): BinanceClient {
  if (!shared) shared = new BinanceClient({ baseUrl: getEnv().BINANCE_BASE_URL });
  return shared;
}
