/**
 * Recently-used sqlite database paths, persisted in localStorage. Used by
 * the setup wizard and the Database settings tab to provide one-click
 * switching between research-project databases.
 *
 * Scoped to the webview's storage — fine for desktop (single Tauri origin)
 * and fine for web (per-browser). Not synced across machines by design.
 */

const KEY = "fieldbase.recent-sqlite";
const MAX = 8;

export function loadRecentSqlite(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p): p is string => typeof p === "string" && p !== "");
  } catch {
    return [];
  }
}

export function rememberRecentSqlite(path: string): void {
  if (typeof localStorage === "undefined") return;
  if (path === "") return;
  const filtered = loadRecentSqlite().filter((p) => p !== path);
  filtered.unshift(path);
  try {
    localStorage.setItem(KEY, JSON.stringify(filtered.slice(0, MAX)));
  } catch {
    // Quota exceeded or storage disabled — silently drop. The list is a
    // convenience, not a source of truth.
  }
}

export function forgetRecentSqlite(path: string): void {
  if (typeof localStorage === "undefined") return;
  const filtered = loadRecentSqlite().filter((p) => p !== path);
  try {
    localStorage.setItem(KEY, JSON.stringify(filtered));
  } catch {
    // ignore
  }
}
