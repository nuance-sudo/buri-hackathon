const MAX_ENTRIES = 3;

interface InFlight<T> {
  readonly controller: AbortController;
  readonly promise: Promise<T>;
}

export class MonthCache<T> {
  private readonly cache = new Map<string, T>();
  private readonly inFlight = new Map<string, InFlight<T>>();

  constructor(
    private readonly fetchMonth: (month: string, signal: AbortSignal) => Promise<T>,
  ) {}

  read(month: string): Promise<T> {
    if (this.cache.has(month)) {
      const value = this.cache.get(month) as T;
      this.cache.delete(month);
      this.cache.set(month, value);
      return Promise.resolve(value);
    }

    const existing = this.inFlight.get(month);
    if (existing) return existing.promise;

    const controller = new AbortController();
    const { signal } = controller;
    const promise = (async () => this.fetchMonth(month, signal))()
      .then(value => {
        if (!signal.aborted) {
          this.cache.set(month, value);
          const oldest = this.cache.keys().next();
          if (this.cache.size > MAX_ENTRIES && !oldest.done) this.cache.delete(oldest.value);
        }
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(month)?.controller === controller) this.inFlight.delete(month);
      });
    this.inFlight.set(month, { controller, promise });
    return promise;
  }

  clear(): void {
    this.cache.clear();
    const pending = Array.from(this.inFlight.values());
    this.inFlight.clear();
    for (const entry of pending) entry.controller.abort();
  }
}
