import { readFileSync } from "node:fs";
import path from "node:path";
import type { LoadedPrompt } from "../ai/prompt-loader";

export const FREE_PROMPT_VERSION = "free-v1";

/** Reads prompts/free-vN.system.md. Separate from loadPrompt() so CODE_REVIEW's loader stays untouched. */
export function loadFreePrompt(version = FREE_PROMPT_VERSION, dir = path.join(process.cwd(), "prompts")): LoadedPrompt {
  if (!/^free-v\d+$/.test(version)) throw new Error(`رقم إصدار برومبت الوضع الحر غير صالح: ${version}`);
  const system = readFileSync(path.join(dir, `${version}.system.md`), "utf8").trim();
  const meta = JSON.parse(readFileSync(path.join(dir, `${version}.meta.json`), "utf8")) as { version: string; schema_version: number; market_snapshot?: boolean };
  if (meta.version !== version) throw new Error(`ملف meta لا يطابق الإصدار ${version}`);
  return { version, schemaVersion: meta.schema_version, system, marketSnapshot: meta.market_snapshot === true };
}
