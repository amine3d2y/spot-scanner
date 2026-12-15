import type {
  Breadth, RegimeDetails, RegimePolicy, RegimeResult, RegimeStateName, TfAnalysis, TradeableName,
} from "./types";

export const THRESHOLDS = {
  bull: 65,           // score >= bull  -> BULL
  bear: 40,           // score <  bear  -> BEAR
  risky4hAtrPct: 3.0, // BTC 4H ATR as % of price
  risky1dAtrPct: 6.0, // BTC 1D ATR as % of price
  riskyRangeMultiple: 3, // last 4H candle range >= N x ATR
};

const AR_STRUCT = { UP: "صاعد", DOWN: "هابط", RANGE: "نطاق" } as const;

function tfScore(t: TfAnalysis, w: { structure: number; ema50: number; ema200: number; cross: number }) {
  const s = t.structure === "UP" ? w.structure : t.structure === "RANGE" ? w.structure / 2 : 0;
  return s + (t.aboveEma50 ? w.ema50 : 0) + (t.aboveEma200 ? w.ema200 : 0) + (t.ema50AboveEma200 ? w.cross : 0);
}

export function regimePolicy(state: RegimeStateName): RegimePolicy {
  switch (state) {
    case "BULL":
    case "NEUTRAL":
      return { allowedStrategies: ["A", "B", "C", "D"], reducedRisk: false, newSignals: true };
    case "BEAR": // rebounds / reversals only, reduced risk
      return { allowedStrategies: ["B", "D"], reducedRisk: true, newSignals: true };
    case "RISKY":
      return { allowedStrategies: [], reducedRisk: true, newSignals: false };
  }
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const tfText = (name: string, t: TfAnalysis) =>
  `${name}: هيكل ${AR_STRUCT[t.structure]}، ${t.aboveEma50 ? "فوق" : "تحت"} EMA50 و${t.aboveEma200 ? "فوق" : "تحت"} EMA200`;

export function computeRegime(input: { btc1d: TfAnalysis; btc4h: TfAnalysis; breadth: Breadth }): RegimeResult {
  const { btc1d, btc4h, breadth } = input;

  // BTC 1D: 35, BTC 4H: 25, breadth: 40  => 0..100
  const c1d = tfScore(btc1d, { structure: 15, ema50: 8, ema200: 7, cross: 5 });
  const c4h = tfScore(btc4h, { structure: 10, ema50: 6, ema200: 5, cross: 4 });
  const cBr = breadth.pctAboveEma50 * 25 + breadth.pctUp24h * 15;
  const score = Math.round(Math.max(0, Math.min(100, c1d + c4h + cBr)));

  const riskyTriggers: string[] = [];
  if (btc4h.atrPct >= THRESHOLDS.risky4hAtrPct)
    riskyTriggers.push(`تقلب BTC على 4H مرتفع (ATR ${btc4h.atrPct.toFixed(1)}% من السعر)`);
  if (btc1d.atrPct >= THRESHOLDS.risky1dAtrPct)
    riskyTriggers.push(`تقلب BTC على 1D مرتفع (ATR ${btc1d.atrPct.toFixed(1)}% من السعر)`);
  if (btc4h.atr > 0 && btc4h.lastRange >= THRESHOLDS.riskyRangeMultiple * btc4h.atr)
    riskyTriggers.push(`مدى آخر شمعة 4H يتجاوز ${THRESHOLDS.riskyRangeMultiple}× ATR`);

  let state: RegimeStateName;
  if (riskyTriggers.length) state = "RISKY";
  else if (score >= THRESHOLDS.bull) state = "BULL";
  else if (score < THRESHOLDS.bear) state = "BEAR";
  else state = "NEUTRAL";

  const tradeable: TradeableName = state === "BULL" ? "YES" : state === "RISKY" ? "NO" : "CAUTION";
  const policy = regimePolicy(state);

  const facts = [
    tfText("BTC 1D", btc1d),
    tfText("BTC 4H", btc4h),
    `الاتساع: ${pct(breadth.pctAboveEma50)} من العملات فوق EMA50 (4H)، و${pct(breadth.pctUp24h)} صاعدة خلال 24 ساعة`,
  ];
  let lead: string;
  if (state === "RISKY") lead = `لا إشارات جديدة: ${riskyTriggers.join("؛ ")}`;
  else if (state === "BEAR") lead = "سوق هابط: إشارات الارتداد والانعكاس فقط (B وD) بحجم مخاطرة مخفّض";
  else if (state === "NEUTRAL") lead = "سوق محايد: تداول بحذر وانتقائية";
  else lead = "سوق صاعد: الظروف مناسبة";

  const details: RegimeDetails = {
    btc1d, btc4h, breadth,
    components: { btc1d: c1d, btc4h: c4h, breadth: Math.round(cBr * 10) / 10 },
    riskyTriggers, policy,
  };
  return { state, score, tradeable, reason: `${lead}. ${facts.join(". ")}.`, details };
}
