export interface StatRow {
  status: string;
  verdict: string | null;
  strategy: string;
  regimeState: string | null;
  confidence: number | null;
  entered: boolean;
  rResult: number | null;
  durationMinutes: number | null;
  review: "ENTERED" | "IGNORED" | null;
}

export interface Bucket { n: number; wins: number; losses: number; winRate: number | null; avgR: number | null; totalR: number }

export interface Stats {
  funnel: { total: number; rejected: number; noTrade: number; tracked: number; pending: number; open: number; neverEntered: number };
  overall: Bucket & { avgDurationMinutes: number | null };
  byStrategy: Record<string, Bucket>;
  byRegime: Record<string, Bucket>;
  byConfidence: Record<string, Bucket>;
  byReview: Record<"ENTERED" | "IGNORED" | "NONE", Bucket>;
}

const round = (x: number, p = 2) => Math.round(x * 10 ** p) / 10 ** p;

/** A "result" is an entered signal that has a final R (WON, LOST, or EXPIRED while in the trade). */
const isResult = (r: StatRow) => r.entered && r.rResult !== null && ["WON", "LOST", "EXPIRED"].includes(r.status);

export function bucket(rows: StatRow[]): Bucket {
  const res = rows.filter(isResult);
  const wins = res.filter((r) => r.rResult! > 0).length;
  const total = res.reduce((a, r) => a + r.rResult!, 0);
  return {
    n: res.length, wins, losses: res.length - wins,
    winRate: res.length ? round(wins / res.length, 4) : null,
    avgR: res.length ? round(total / res.length, 3) : null,
    totalR: round(total, 3),
  };
}

const confBand = (c: number | null) => (c === null ? "غير معروف" : c >= 80 ? "80+" : c >= 70 ? "70-79" : c >= 60 ? "60-69" : "<60");

function group(rows: StatRow[], key: (r: StatRow) => string): Record<string, Bucket> {
  const m = new Map<string, StatRow[]>();
  for (const r of rows) { const k = key(r); m.set(k, [...(m.get(k) ?? []), r]); }
  return Object.fromEntries([...m].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, bucket(v)]));
}

export function computeStats(rows: StatRow[]): Stats {
  const tracked = rows.filter((r) => r.verdict === "BUY_ZONE" || r.verdict === "WATCH");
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
    byReview: {
      ENTERED: bucket(tracked.filter((r) => r.review === "ENTERED")),
      IGNORED: bucket(tracked.filter((r) => r.review === "IGNORED")),
      NONE: bucket(tracked.filter((r) => r.review === null)),
    },
  };
}
