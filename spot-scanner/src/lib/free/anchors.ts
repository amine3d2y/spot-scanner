import type { Candle } from "../candles/types";
import { buildContext } from "../detectors/context";
import { supportsAtOrBelow } from "../detectors/levels";
import type { Structure } from "../indicators/swings";
import { activeZones, findDemandZones, findFVG, findOrderBlocks, type Zone, type ZoneKind } from "../detectors/zones";

export const ANCHOR_LOOKBACK = 150;
export const ANCHOR_PIVOTS_PER_SIDE = 5;
export const ANCHOR_ZONES_PER_KIND = 3;
export const ANCHOR_RANGE_BARS = 48;

/** Structural prices computed by code. The model may copy these (and only these, plus real candle numbers). */
export interface FreeAnchors {
  structure: Structure;
  atr: number;
  ema50: number;
  ema200: number;
  /** Confirmed swing highs / lows (last 150 candles, oldest to newest). */
  swing_highs: number[];
  swing_lows: number[];
  /** Clustered support/resistance levels, ascending. */
  levels: number[];
  /** Active FVG / OB / Demand zones, newest first within each kind. */
  zones: Array<{ kind: ZoneKind; low: number; high: number }>;
  range_high: number;
  range_low: number;
}

export interface FreeAnchorSet {
  anchors: FreeAnchors;
  /** Every price in `anchors` (rounded exactly as sent), flat. ATR is not a price and is excluded. */
  prices: number[];
  price: number;
  closeTime: number;
  atr: number;
  rvol: number;
  distFromSupportPct: number;
}

const round = (v: number, d: number) => Number(v.toFixed(d));
function decimalsOf(v: number): number {
  for (let d = 0; d < 12; d++) if (Math.abs(round(v, d) - v) <= Math.abs(v) * 1e-12) return d;
  return 12;
}

/** `c4h` must be CLOSED candles (at least 210), oldest to newest. Throws when there is not enough history. */
export function computeFreeAnchors(c4h: Candle[]): FreeAnchorSet {
  const ctx = buildContext(c4h);
  const c = ctx.c, n = c.length;
  const from = Math.max(0, n - ANCHOR_LOOKBACK);

  let dec = 0;
  for (const k of c.slice(from)) dec = Math.max(dec, decimalsOf(k.open), decimalsOf(k.high), decimalsOf(k.low), decimalsOf(k.close));
  const r = (v: number) => round(v, dec);

  const all: Zone[] = [
    ...findFVG(c, ctx.atrArr),
    ...findOrderBlocks(c, ctx.atrArr),
    ...findDemandZones(c, ctx.atrArr, ctx.lows.map((p) => p.index)),
  ].filter((z) => z.index >= from);
  const active = activeZones(all, c);
  const zones: FreeAnchors["zones"] = [];
  for (const kind of ["FVG", "OB", "DEMAND"] as const) {
    active.filter((z) => z.kind === kind).sort((a, b) => b.formedAt - a.formedAt).slice(0, ANCHOR_ZONES_PER_KIND)
      .forEach((z) => zones.push({ kind, low: r(z.low), high: r(z.high) }));
  }

  const rangeSlice = c.slice(-ANCHOR_RANGE_BARS);
  const anchors: FreeAnchors = {
    structure: ctx.structure,
    atr: r(ctx.atr),
    ema50: r(ctx.ema50),
    ema200: r(ctx.ema200),
    swing_highs: ctx.highs.filter((p) => p.index >= from).slice(-ANCHOR_PIVOTS_PER_SIDE).map((p) => r(p.price)),
    swing_lows: ctx.lows.filter((p) => p.index >= from).slice(-ANCHOR_PIVOTS_PER_SIDE).map((p) => r(p.price)),
    levels: ctx.levels.map(r),
    zones,
    range_high: r(Math.max(...rangeSlice.map((k) => k.high))),
    range_low: r(Math.min(...rangeSlice.map((k) => k.low))),
  };

  const supports = supportsAtOrBelow(ctx.levels, ctx.last.close);
  const supportRef = supports[0] ?? Math.min(...rangeSlice.map((k) => k.low));
  return {
    anchors,
    prices: anchorPrices(anchors),
    price: ctx.last.close,
    closeTime: ctx.last.closeTime,
    atr: ctx.atr,
    rvol: ctx.rvol,
    distFromSupportPct: ((ctx.last.close - supportRef) / ctx.last.close) * 100,
  };
}

export function anchorPrices(a: FreeAnchors): number[] {
  return [...new Set([
    a.ema50, a.ema200, a.range_high, a.range_low,
    ...a.swing_highs, ...a.swing_lows, ...a.levels,
    ...a.zones.flatMap((z) => [z.low, z.high]),
  ].filter(Number.isFinite))].sort((x, y) => x - y);
}
