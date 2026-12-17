export type SignalMode = "CODE_REVIEW" | "FREE";

export interface StatRow {
  /** Absent => CODE_REVIEW (every signal stored before the FREE mode existed). */
  mode?: SignalMode;
  status: string;
  verdict: string | null;
  strategy: string;
  regimeState: string | null;
  confidence: number | null;
  entered: boolean;
  rResult: number | null;
  durationMinutes: number | null;
  review: "ENTERED" | "IGNORED" | null;
  /** 1H confirmation at signal time. null/absent => unknown. */
  confirmed1h?: boolean | null;
  /** Legacy-model baseline for the same signal (TOUCH entry, no costs). Optional: absent => no baseline. */
  touchEntered?: boolean;
  rResultTouchGross?: number | null;
}

export interface Bucket { n: number; wins: number; losses: number; winRate: number | null; avgR: number | null; totalR: number }

/** Size of the optimistic bias: current model (MID + costs by default) vs the old TOUCH model without costs. */
export interface Comparison { adjusted: Bucket; touchGross: Bucket; biasR: number | null }

export interface Stats {
  funnel: { total: number; rejected: number; noTrade: number; tracked: number; pending: number; open: number; neverEntered: number };
  overall: Bucket & { avgDurationMinutes: number | null };
  byStrategy: Record<string, Bucket>;
  byRegime: Record<string, Bucket>;
  byConfidence: Record<string, Bucket>;
  byReview: Record<"ENTERED" | "IGNORED" | "NONE", Bucket>;
  byConfirm1h: Record<string, Bucket>;
  comparison: { overall: Comparison; byStrategy: Record<string, Comparison> };
}

const round = (x: number, p = 2) => Math.round(x * 10 ** p) / 10 ** p;

/** A "result" is an entered signal that has a final R (WON, LOST, or EXPIRED while in the trade). */
const isResult = (r: StatRow) => r.entered && r.rResult !== null && ["WON", "LOST", "EXPIRED"].includes(r.status);

function bucketOfR(rs: number[]): Bucket {
  const wins = rs.filter((r) => r > 0).length;
  const total = rs.reduce((a, r) => a + r, 0);
  return {
    n: rs.length, wins, losses: rs.length - wins,
    winRate: rs.length ? round(wins / rs.length, 4) : null,
    avgR: rs.length ? round(total / rs.length, 3) : null,
    totalR: round(total, 3),
  };
}

export function bucket(rows: StatRow[]): Bucket {
  return bucketOfR(rows.filter(isResult).map((r) => r.rResult!));
}

/** Same bucket, but from the legacy baseline (TOUCH entry, no costs). */
export function touchBucket(rows: StatRow[]): Bucket {
  return bucketOfR(rows.filter((r) => r.touchEntered === true && r.rResultTouchGross != null).map((r) => r.rResultTouchGross!));
}

export function compare(rows: StatRow[]): Comparison {
  const adjusted = bucket(rows), touchGross = touchBucket(rows);
  const biasR = adjusted.avgR !== null && touchGross.avgR !== null ? round(touchGross.avgR - adjusted.avgR, 3) : null;
  return { adjusted, touchGross, biasR };
}

const confBand = (c: number | null) => (c === null ? "غير معروف" : c >= 80 ? "80+" : c >= 70 ? "70-79" : c >= 60 ? "60-69" : "<60");

function group(rows: StatRow[], key: (r: StatRow) => string): Record<string, Bucket> {
  const m = new Map<string, StatRow[]>();
  for (const r of rows) { const k = key(r); m.set(k, [...(m.get(k) ?? []), r]); }
  return Object.fromEntries([...m].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, bucket(v)]));
}

/** Statistics of one mode only. The two modes are never mixed. */
export function computeStats(allRows: StatRow[], mode: SignalMode = "CODE_REVIEW"): Stats {
  const rows = allRows.filter((r) => (r.mode ?? "CODE_REVIEW") === mode);
  const tracked = rows.filter((r) => r.verdict === "BUY_ZONE" || r.verdict === "WATCH");
  const byStrategyRows = new Map<string, StatRow[]>();
  for (const r of tracked) byStrategyRows.set(r.strategy, [...(byStrategyRows.get(r.strategy) ?? []), r]);
  const results = tracked.filter(isResult);
  const durs = results.map((r) => r.durationMinutes).filter((x): x is number => x !== null);
  return {
    funnel: {
      total: rows.length,
      rejected: rows.filter((r) => r.status === "REJECTED").length,
      noTrade: rows.filter((r) => r.status === "NO_TRADE").length,
      tracked: tracked.length,
      pending: tracked.filter((r) => r.status === "PENDING").length,
      open: tracked.filter((r) => r.status === "OPEN").length,
      neverEntered: tracked.filter((r) => r.status === "EXPIRED" && !r.entered).length,
    },
    overall: { ...bucket(tracked), avgDurationMinutes: durs.length ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : null },
    byStrategy: group(tracked, (r) => r.strategy),
    byRegime: group(tracked, (r) => r.regimeState ?? "غير معروف"),
    byConfidence: group(tracked, (r) => confBand(r.confidence)),
    byConfirm1h: group(tracked, (r) => (r.confirmed1h === true ? "مع تأكيد 1H" : r.confirmed1h === false ? "بدون تأكيد 1H" : "غير معروف")),
    byReview: {
      ENTERED: bucket(tracked.filter((r) => r.review === "ENTERED")),
      IGNORED: bucket(tracked.filter((r) => r.review === "IGNORED")),
      NONE: bucket(tracked.filter((r) => r.review === null)),
    },
    comparison: {
      overall: compare(tracked),
      byStrategy: Object.fromEntries([...byStrategyRows].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, compare(v)])),
    },
  };
}
