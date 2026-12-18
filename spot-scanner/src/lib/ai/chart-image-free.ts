import { createCanvas } from "@napi-rs/canvas";
import type { Candle } from "../candles/types";
import { ema } from "../indicators/ema";
import { FREE_CHART_BARS } from "../settings-schema";

const W = 1000, H = 560, PAD = { l: 12, r: 12, t: 12, b: 12 };
const VOL_H = 100; // bottom strip for volume bars
const COLORS = {
  bg: "#0f1620", up: "#3fb68b", down: "#e5604d", ema50: "#e0b04a", ema200: "#5b9bd5",
  volUp: "rgba(63,182,139,0.45)", volDown: "rgba(229,96,77,0.45)", level: "#8a94a6",
};

export interface FreeChartOptions {
  /** Default false: the FREE image carries no levels, zones or targets (nothing hints at an answer). */
  drawLevelsInFreeImage?: boolean;
  /** Drawn only when drawLevelsInFreeImage is true. Never used to scale the chart. */
  levels?: number[];
}

/**
 * Server-side PNG for FREE mode: candles, EMA50, EMA200 and volume bars only. No text (fonts are not
 * guaranteed in slim containers; all prices travel as JSON). `candles` must be CLOSED candles.
 */
export function renderFreeChartPng(candles: Candle[], bars = 80, opts: FreeChartOptions = {}): Buffer {
  const n = Math.min(Math.max(Math.round(bars), FREE_CHART_BARS.min), FREE_CHART_BARS.max);
  const view = candles.slice(-n);
  const offset = candles.length - view.length;
  const closes = candles.map((c) => c.close);
  const e50 = ema(closes, 50).slice(offset), e200 = ema(closes, 200).slice(offset);

  const lo = Math.min(...view.map((c) => c.low)), hi = Math.max(...view.map((c) => c.high));
  const span = hi - lo || hi * 0.01 || 1;
  const top = hi + span * 0.03, bot = lo - span * 0.03;
  const plotBottom = H - PAD.b - VOL_H - 8;
  const y = (p: number) => PAD.t + ((top - p) / (top - bot)) * (plotBottom - PAD.t);
  const step = (W - PAD.l - PAD.r) / view.length;
  const x = (i: number) => PAD.l + step * (i + 0.5);

  const cv = createCanvas(W, H);
  const g = cv.getContext("2d");
  g.fillStyle = COLORS.bg; g.fillRect(0, 0, W, H);

  if (opts.drawLevelsInFreeImage) {
    g.strokeStyle = COLORS.level; g.lineWidth = 1; g.setLineDash([6, 5]);
    for (const p of opts.levels ?? []) {
      if (p < bot || p > top) continue;
      g.beginPath(); g.moveTo(PAD.l, y(p)); g.lineTo(W - PAD.r, y(p)); g.stroke();
    }
    g.setLineDash([]);
  }

  const maxVol = Math.max(...view.map((c) => c.volume), 1);
  view.forEach((c, i) => {
    const h = Math.max(1, (c.volume / maxVol) * VOL_H);
    g.fillStyle = c.close >= c.open ? COLORS.volUp : COLORS.volDown;
    g.fillRect(x(i) - step * 0.35, H - PAD.b - h, step * 0.7, h);
  });

  view.forEach((c, i) => {
    const color = c.close >= c.open ? COLORS.up : COLORS.down;
    g.strokeStyle = color; g.fillStyle = color; g.lineWidth = 1;
    g.beginPath(); g.moveTo(x(i), y(c.high)); g.lineTo(x(i), y(c.low)); g.stroke();
    const bodyTop = y(Math.max(c.open, c.close)), bodyH = Math.max(1, Math.abs(y(c.open) - y(c.close)));
    g.fillRect(x(i) - step * 0.35, bodyTop, step * 0.7, bodyH);
  });

  const plot = (arr: number[], color: string) => {
    g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
    let started = false;
    arr.forEach((v, i) => {
      if (!Number.isFinite(v) || v < bot || v > top) { started = false; return; }
      if (!started) { g.moveTo(x(i), y(v)); started = true; } else g.lineTo(x(i), y(v));
    });
    g.stroke();
  };
  plot(e50, COLORS.ema50);
  plot(e200, COLORS.ema200);

  return cv.toBuffer("image/png");
}
