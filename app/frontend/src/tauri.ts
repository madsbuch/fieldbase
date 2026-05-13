/**
 * Tauri-only helpers. Safe to import from anywhere — the only runtime side
 * effect is a dynamic `import()` of `@tauri-apps/plugin-dialog`, gated behind
 * `isTauri()` so the browser bundle never resolves it.
 */

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const SQLITE_FILTERS = [
  { name: "SQLite", extensions: ["sqlite", "sqlite3", "db"] },
  { name: "All files", extensions: ["*"] },
];

/**
 * Native file picker for a sqlite database. "open" picks an existing file;
 * "save" lets the user pick a path for a new one. Returns the absolute path
 * or null if the user cancelled (or we're not in Tauri).
 */
export async function pickSqliteFile(mode: "open" | "save"): Promise<string | null> {
  if (!isTauri()) return null;
  const mod = await import("@tauri-apps/plugin-dialog");
  if (mode === "open") {
    const result = await mod.open({
      multiple: false,
      directory: false,
      filters: SQLITE_FILTERS,
    });
    return typeof result === "string" ? result : null;
  }
  const result = await mod.save({
    defaultPath: "fieldbase.sqlite",
    filters: SQLITE_FILTERS,
  });
  return typeof result === "string" ? result : null;
}
