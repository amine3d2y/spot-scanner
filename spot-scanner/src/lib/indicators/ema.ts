/** EMA seeded with the SMA of the first `period` values. Result has the same length; leading entries are NaN. */
export function ema(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  if (period < 1 || values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < period; i++) prev += values[i]!;
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function lastValid(arr: number[]): number | null {
  for (let i = arr.length - 1; i >= 0; i--) if (Number.isFinite(arr[i]!)) return arr[i]!;
  return null;
}
