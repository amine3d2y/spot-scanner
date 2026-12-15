export interface Candle {
  openTime: number;   // ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
  closeTime: number;  // ms (Binance: last ms of the candle)
}
