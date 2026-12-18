import { bucket, type Bucket, type SignalMode, type StatRow } from "./compute";

/** A stats row that also knows which symbol/candle it belongs to (needed to match the two modes). */
export type ModeStatRow = StatRow & { symbol: string; candleCloseTime: number; mode: SignalMode };

export interface TokenUsage { calls: number; tokensIn: number; tokensOut: number }
/** USD per million tokens. */
export interface Pricing { inPerMTok: number; outPerMTok: number }

export interface ModeSummary {
  mode: SignalMode;
  /** Every stored analysis of this mode (also NO_TRADE and REJECTED: each one cost a model call). */
  analyzed: number;
  /** BUY_ZONE / WATCH. */
  tracked: number;
  /** Tracked and no longer waiting for entry (status != PENDING): the denominator of the entry rate. */
  resolved: number;
  entered: number;
  entryRate: number | null;
  /** Entered signals with a final R (WON / LOST / EXPIRED in the trade). */
  results: number;
  winRate: number | null;
  /** Average R after fees and slippage (the execution model of item 5). */
  avgR: number | null;
  /** null => this mode has no recorded usage (or it is zero). */
  tokens: { in: number; out: number; total: number } | null;
  tokensPerAnalysis: number | null;
  /** Total approximate cost of the mode so far; null without prices or without usage. */
  costUsd: number | null;
  /** costUsd / tracked signals: what one actionable signal cost on average. */
  costPerSignalUsd: number | null;
}

export interface Overlap {
  /** (symbol, 4H candle) cells where BOTH modes produced a tracked signal. */
  both: { cells: number; codeReview: Bucket; free: Bucket };
  onlyCodeReview: { cells: number; result: Bucket };
  onlyFree: { cells: number; result: Bucket };
}

export interface ModeComparison { codeReview: ModeSummary; free: ModeSummary; overlap: Overlap; pricing: Pricing | null }

const round = (x: number, p = 2) => Math.round(x * 10 ** p) / 10 ** p;
const isTracked = (r: StatRow) => r.verdict === "BUY_ZONE" || r.verdict === "WATCH";
const modeOf = (r: StatRow): SignalMode => r.mode ?? "CODE_REVIEW";

/** Prices come from AI_PRICE_IN_PER_MTOK / AI_PRICE_OUT_PER_MTOK (USD per million tokens). Both or none. */
export function tokenPricing(env: Record<string, string | undefined> = process.env): Pricing | null {
  const read = (v: string | undefined) => {
    if (v === undefined || v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const inPerMTok = read(env.AI_PRICE_IN_PER_MTOK), outPerMTok = read(env.AI_PRICE_OUT_PER_MTOK);
  return inPerMTok === null || outPerMTok === null ? null : { inPerMTok, outPerMTok };
}

export function computeModeSummary(
  rows: StatRow[], mode: SignalMode, counts: { analyzed: number; tracked: number }, usage: TokenUsage | null, pricing: Pricing | null,
): ModeSummary {
  const tracked = rows.filter((r) => modeOf(r) === mode && isTracked(r));
  const resolved = tracked.filter((r) => r.status !== "PENDING");
  const entered = resolved.filter((r) => r.entered).length;
  const b = bucket(tracked);

  const total = usage ? usage.tokensIn + usage.tokensOut : 0;
  const tokens = usage && total > 0 ? { in: usage.tokensIn, out: usage.tokensOut, total } : null;
  const costUsd = tokens && pricing ? round((tokens.in / 1e6) * pricing.inPerMTok + (tokens.out / 1e6) * pricing.outPerMTok, 4) : null;
  return {
    mode, analyzed: counts.analyzed, tracked: counts.tracked, resolved: resolved.length, entered,
    entryRate: resolved.length ? round(entered / resolved.length, 4) : null,
    results: b.n, winRate: b.winRate, avgR: b.avgR,
    tokens,
    tokensPerAnalysis: tokens && counts.analyzed > 0 ? Math.round(tokens.total / counts.analyzed) : null,
    costUsd,
    costPerSignalUsd: costUsd !== null && counts.tracked > 0 ? round(costUsd / counts.tracked, 4) : null,
  };
}

/**
 * Which (symbol, 4H candle) cells each mode found. Only tracked signals (BUY_ZONE/WATCH) count. A cell can hold several
 * signals of one mode (CODE_REVIEW can fire A and C on the same candle): `cells` counts cells, the buckets count signals.
 */
export function computeOverlap(rows: ModeStatRow[]): Overlap {
  const cells = new Map<string, { cr: ModeStatRow[]; free: ModeStatRow[] }>();
  for (const r of rows.filter(isTracked)) {
    const k = `${r.symbol}|${r.candleCloseTime}`;
    const c = cells.get(k) ?? { cr: [], free: [] };
    (r.mode === "FREE" ? c.free : c.cr).push(r);
    cells.set(k, c);
  }
  const both = { cr: [] as ModeStatRow[], free: [] as ModeStatRow[], n: 0 };
  const onlyCr = { rows: [] as ModeStatRow[], n: 0 }, onlyFree = { rows: [] as ModeStatRow[], n: 0 };
  for (const c of cells.values()) {
    if (c.cr.length && c.free.length) { both.n++; both.cr.push(...c.cr); both.free.push(...c.free); }
    else if (c.cr.length) { onlyCr.n++; onlyCr.rows.push(...c.cr); }
    else { onlyFree.n++; onlyFree.rows.push(...c.free); }
  }
  return {
    both: { cells: both.n, codeReview: bucket(both.cr), free: bucket(both.free) },
    onlyCodeReview: { cells: onlyCr.n, result: bucket(onlyCr.rows) },
    onlyFree: { cells: onlyFree.n, result: bucket(onlyFree.rows) },
  };
}
