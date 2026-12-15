/**
 * RR convention (used by detectors AND by the post-AI validator):
 *   rr = (target - entryMid) / (entryMid - stopLoss), where entryMid = (entryLow + entryHigh) / 2
 * and the headline `rr` of a signal is the RR to T2.
 */
export function computeRR(entryLow: number, entryHigh: number, stopLoss: number, target: number): number {
  const mid = (entryLow + entryHigh) / 2;
  const risk = mid - stopLoss;
  return risk > 0 ? (target - mid) / risk : NaN;
}

/**
 * Up to 3 ascending targets above the entry. Prefers real levels (resistances, extras) that are at
 * least 1R away and 0.5R apart; remaining slots are filled with R-multiples. Never returns a target
 * below entry + 1R.
 */
export function buildTargets(entryMid: number, stopLoss: number, levelsAbove: number[], extras: number[] = []): [number, number, number] {
  const R = entryMid - stopLoss;
  const out: number[] = [];
  const cand = [...levelsAbove, ...extras].filter((l) => l >= entryMid + R).sort((a, b) => a - b);
  for (const l of cand) {
    if (out.length === 3) break;
    if (out.length === 0 || l - out[out.length - 1]! >= 0.5 * R) out.push(l);
  }
  for (let k = 1; out.length < 3; k++) {
    const v = entryMid + k * R;
    if (out.length === 0 || v - out[out.length - 1]! >= 0.5 * R) out.push(v);
  }
  return [out[0]!, out[1]!, out[2]!];
}

export const resistancesAbove = (levels: number[], price: number) => levels.filter((l) => l > price).sort((a, b) => a - b);
export const supportsAtOrBelow = (levels: number[], price: number) => levels.filter((l) => l <= price).sort((a, b) => b - a);
