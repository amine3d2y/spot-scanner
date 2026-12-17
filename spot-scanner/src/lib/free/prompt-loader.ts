import { readFileSync } from "node:fs";
import path from "node:path";

export interface LoadedFreePrompt {
  version: string;
  schemaVersion: number;
  system: string;
  marketSnapshot: boolean;
}

/** FREE prompt versions are named free-vN and intentionally bypass the CODE_REVIEW loader. */
export function loadFreePrompt(version = "free-v1", dir = path.join(process.cwd(), "prompts")): LoadedFreePrompt {
  if (!/^free-v\d+$/.test(version)) throw new Error(`رقم إصدار برومبت FREE غير صالح: ${version}`);
  const system = readFileSync(path.join(dir, `${version}.system.md`), "utf8").trim();
  const meta = JSON.parse(readFileSync(path.join(dir, `${version}.meta.json`), "utf8")) as {
    version: string; schema_version: number; market_snapshot?: boolean; mode?: string;
  };
  if (meta.version !== version || meta.mode !== "FREE") throw new Error(`ملف meta لا يطابق إصدار FREE ${version}`);
  return { version, schemaVersion: meta.schema_version, system, marketSnapshot: meta.market_snapshot === true };
}
