import { createCanvas } from "@napi-rs/canvas";
import type { Candle } from "../candles/types";
import { ema } from "../indicators/ema";

const W = 1000, H = 560;
const PAD = { l: 14, r: 14, t: 14, b: 12 };
const COLORS = { bg: "#0f1620", up: "#3fb68b", down: "#e5604d", ema50: "#e0b04a", ema200: "#5b9bd5", volume: "#52677d" };

/** FREE chart: candles, EMA50/200 and volume only. No levels, zones, targets or text. */
export function renderFreeChartPng(candles: Candle[], bars = 80): Buffer {
  const view = candles.slice(-Math.max(1, Math.min(150, bars)));
  if (!view.length) throw new Error("لا توجد شموع لرسم صورة FREE");
  const offset = candles.length - view.length;
  const closes = candles.map(c => c.close);
  const e50 = ema(closes, 50).slice(offset), e200 = ema(closes, 200).slice(offset);
  const priceTop = Math.max(...view.map(c => c.high));
  const priceBottom = Math.min(...view.map(c => c.low));
  const span = Math.max(priceTop - priceBottom, priceTop * 0.001);
  const top = priceTop + span * 0.08, bottom = priceBottom - span * 0.08;
  const plotBottom = H * 0.78, plotTop = PAD.t;
  const y = (p: number) => plotTop + (top - p) / (top - bottom) * (plotBottom - plotTop);
  const step = (W - PAD.l - PAD.r) / view.length;
  const x = (i: number) => PAD.l + step * (i + 0.5);
  const cv = createCanvas(W, H), g = cv.getContext("2d");
  g.fillStyle = COLORS.bg; g.fillRect(0, 0, W, H);
  const maxVol = Math.max(...view.map(c => c.volume), 1);
  view.forEach((c, i) => {
    const color = c.close >= c.open ? COLORS.up : COLORS.down;
    g.strokeStyle = color; g.fillStyle = color; g.lineWidth = 1;
    g.beginPath(); g.moveTo(x(i), y(c.high)); g.lineTo(x(i), y(c.low)); g.stroke();
    const bodyTop = y(Math.max(c.open, c.close));
    g.fillRect(x(i) - step * 0.34, bodyTop, step * 0.68, Math.max(1, Math.abs(y(c.open) - y(c.close))));
    const vh = (c.volume / maxVol) * (H * 0.17);
    g.fillStyle = COLORS.volume; g.fillRect(x(i) - step * 0.34, H - PAD.b - vh, step * 0.68, vh);
  });
  const plot = (values: number[], color: string) => {
    g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
    let started = false;
    values.forEach((v, i) => {
      if (!Number.isFinite(v)) return;
      if (!started) { g.moveTo(x(i), y(v)); started = true; } else g.lineTo(x(i), y(v));
    });
    g.stroke();
  };
  plot(e50, COLORS.ema50); plot(e200, COLORS.ema200);
  return cv.toBuffer("image/png");
}
