import { readFileSync } from "node:fs";
import path from "node:path";

export interface LoadedPrompt {
  version: string;
  schemaVersion: number;
  system: string;
  /** This version expects OHLCV + indicator series in the user payload (meta: market_snapshot). */
  marketSnapshot?: boolean;
}

/** Reads prompts/<version>.system.md. The version is stored with every signal. */
export function loadPrompt(version: string, dir = path.join(process.cwd(), "prompts")): LoadedPrompt {
  if (!/^v\d+$/.test(version)) throw new Error(`رقم إصدار البرومبت غير صالح: ${version}`);
  const system = readFileSync(path.join(dir, `${version}.system.md`), "utf8").trim();
  const meta = JSON.parse(readFileSync(path.join(dir, `${version}.meta.json`), "utf8")) as { version: string; schema_version: number; market_snapshot?: boolean };
  if (meta.version !== version) throw new Error(`ملف meta لا يطابق الإصدار ${version}`);
  return { version, schemaVersion: meta.schema_version, system, marketSnapshot: meta.market_snapshot === true };
}
