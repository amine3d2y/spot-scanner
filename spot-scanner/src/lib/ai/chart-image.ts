import { createCanvas } from "@napi-rs/canvas";
import type { Candle } from "../candles/types";
import { ema } from "../indicators/ema";
import type { Candidate } from "../detectors/types";

const W = 1000, H = 560, PAD = { l: 12, r: 12, t: 12, b: 12 };
const COLORS = {
  bg: "#0f1620", up: "#3fb68b", down: "#e5604d", ema50: "#e0b04a", ema200: "#5b9bd5",
  support: "#3fb68b", resistance: "#e5604d", zone: "rgba(63,182,139,0.22)", sl: "#ff3b30", target: "#ffffff",
};

/**
 * Server-side PNG for the model (lightweight-charts only runs in a browser).
 * No text is drawn on purpose: fonts are not guaranteed in slim containers and all prices are sent as JSON.
 * `candles` must be CLOSED candles.
 */
export function renderChartPng(candles: Candle[], cand: Candidate, bars = 80): Buffer {
  const view = candles.slice(-bars);
  const offset = candles.length - view.length;
  const closes = candles.map((c) => c.close);
  const e50 = ema(closes, 50).slice(offset), e200 = ema(closes, 200).slice(offset);

  const lines = [cand.entryLow, cand.entryHigh, cand.stopLoss, ...cand.targets, ...cand.levels.supports, ...cand.levels.resistances];
  const lo = Math.min(...view.map((c) => c.low), cand.stopLoss);
  const hi = Math.max(...view.map((c) => c.high), cand.targets[0]);
  // keep far-away levels out of the scale so candles stay readable
  const span = hi - lo, vis = (p: number) => p >= lo - span * 0.1 && p <= hi + span * 0.25;
  const top = Math.max(hi, ...lines.filter(vis)) + span * 0.03;
  const bot = Math.min(lo, ...lines.filter(vis)) - span * 0.03;
  const y = (p: number) => PAD.t + ((top - p) / (top - bot)) * (H - PAD.t - PAD.b);
  const step = (W - PAD.l - PAD.r) / view.length;
  const x = (i: number) => PAD.l + step * (i + 0.5);

  const cv = createCanvas(W, H);
  const g = cv.getContext("2d");
  g.fillStyle = COLORS.bg; g.fillRect(0, 0, W, H);

  const hline = (p: number, color: string, width: number, dash: number[] = []) => {
    if (!vis(p)) return;
    g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash);
    g.beginPath(); g.moveTo(PAD.l, y(p)); g.lineTo(W - PAD.r, y(p)); g.stroke(); g.setLineDash([]);
  };

  g.fillStyle = COLORS.zone;
  g.fillRect(PAD.l, y(cand.entryHigh), W - PAD.l - PAD.r, y(cand.entryLow) - y(cand.entryHigh));
  cand.levels.supports.forEach((p) => hline(p, COLORS.support, 1, [6, 5]));
  cand.levels.resistances.forEach((p) => hline(p, COLORS.resistance, 1, [6, 5]));
  hline(cand.stopLoss, COLORS.sl, 2);
  cand.targets.forEach((p) => hline(p, COLORS.target, 1, [2, 4]));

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
      if (!Number.isFinite(v)) return;
      if (!started) { g.moveTo(x(i), y(v)); started = true; } else g.lineTo(x(i), y(v));
    });
    g.stroke();
  };
  plot(e50, COLORS.ema50);
  plot(e200, COLORS.ema200);

  return cv.toBuffer("image/png");
}
