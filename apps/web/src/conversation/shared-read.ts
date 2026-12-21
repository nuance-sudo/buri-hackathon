// Each instance belongs to one snapshot and one data source. Two controls can
// need the same day concurrently, and either one may subsequently cancel.
export function shareRead<T>(load: (key: string, signal: AbortSignal) => Promise<T>) {
  interface Pending {
    controller: AbortController;
    readers: number;
    result: Promise<T>;
  }
  const pending = new Map<string, Pending>();
  return async (key: string, signal: AbortSignal): Promise<T> => {
    signal.throwIfAborted();
    let current = pending.get(key);
    if (!current) {
      const controller = new AbortController();
      const result = load(key, controller.signal).finally(() => {
        if (pending.get(key)?.controller === controller) pending.delete(key);
      });
      current = { controller, readers: 0, result };
      pending.set(key, current);
    }
    const entry = current;
    entry.readers++;
    return new Promise<T>((resolve, reject) => {
      function cancel() {
        reject(signal.reason);
        if (--entry.readers === 0 && pending.get(key) === entry) {
          pending.delete(key);
          entry.controller.abort();
        }
      }
      signal.addEventListener("abort", cancel, { once: true });
      entry.result.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
      if (signal.aborted) cancel();
    });
  };
}
