export type ApiQuery = Record<string, string | number | boolean | undefined>;

export function apiUrl(path: string, query: ApiQuery = {}, origin?: string): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const endpoint = path.replace(/^\/+/, "");
  return `${origin ? origin.replace(/\/+$/, "") : "."}/${endpoint}${params.size ? "?" + params : ""}`;
}
