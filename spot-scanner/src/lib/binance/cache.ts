/** In-memory TTL cache with in-flight de-duplication (same key => one request). */
export class TtlCache<T> {
  private store = new Map<string, { value: T; expiresAt: number }>();
  private inflight = new Map<string, Promise<T>>();

  constructor(private now: () => number = Date.now) {}

  async getOrLoad(key: string, ttlMs: (value: T) => number, load: () => Promise<T>): Promise<T> {
    const hit = this.store.get(key);
    if (hit && hit.expiresAt > this.now()) return hit.value;

    const pending = this.inflight.get(key);
    if (pending) return pending;

    const p = load()
      .then((value) => {
        this.store.set(key, { value, expiresAt: this.now() + ttlMs(value) });
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  clear() { this.store.clear(); }
  get size() { return this.store.size; }
}
