#!/usr/bin/env bun
/**
 * Pre-flight check for `bun run tauri:dev` / `tauri:build`. Validates that
 * every file Tauri's build script will reference actually exists on disk, so
 * we fail with a friendly message before cargo spends 30s discovering the
 * same thing via a proc-macro panic.
 *
 * Checks:
 *   - desktop/src-tauri/icons/{32x32,128x128,128x128@2x,icon.icns,icon.ico}
 *   - backend/sidecar-bin/fieldbase-backend-<target-triple>
 *   - frontend bundle output directory (only when checking a release build)
 *
 * Exit code 0 = ready to go, 1 = something to fix (printed with hint).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

const repoRoot = new URL("../", import.meta.url).pathname;

interface Check {
  what: string;
  path: string;
  fix: string;
}

function sidecarTriple(): string {
  // Bun target → Rust target triple. Add as you support more platforms.
  if (process.platform === "darwin" && process.arch === "arm64") return "aarch64-apple-darwin";
  if (process.platform === "darwin" && process.arch === "x64") return "x86_64-apple-darwin";
  if (process.platform === "linux" && process.arch === "x64") return "x86_64-unknown-linux-gnu";
  if (process.platform === "linux" && process.arch === "arm64") return "aarch64-unknown-linux-gnu";
  if (process.platform === "win32" && process.arch === "x64") return "x86_64-pc-windows-msvc";
  throw new Error(`Unsupported host platform: ${process.platform}/${process.arch}`);
}

function iconChecks(): Check[] {
  const dir = join(repoRoot, "desktop/src-tauri/icons");
  const fix = "bun run --filter @fieldbase/desktop icons";
  return ["32x32.png", "128x128.png", "128x128@2x.png", "icon.icns", "icon.ico"].map((file) => ({
    what: `Tauri icon ${file}`,
    path: join(dir, file),
    fix,
  }));
}

function sidecarCheck(): Check {
  const triple = sidecarTriple();
  return {
    what: `Backend sidecar binary (${triple})`,
    path: join(repoRoot, "backend/sidecar-bin", `fieldbase-backend-${triple}`),
    fix: "bun run --filter @fieldbase/backend build:sidecar",
  };
}

function buildOutputCheck(): Check {
  return {
    what: "Frontend production bundle",
    path: join(repoRoot, "frontend/dist/index.html"),
    fix: "bun run --filter @fieldbase/frontend build",
  };
}

const mode = (process.argv[2] ?? "dev") as "dev" | "build";

const checks: Check[] = [...iconChecks(), sidecarCheck()];
if (mode === "build") checks.push(buildOutputCheck());

let failures = 0;
for (const c of checks) {
  if (existsSync(c.path)) {
    console.log(`  ok  ${c.what}`);
  } else {
    failures++;
    console.error(`  ✗   ${c.what}`);
    console.error(`        missing: ${c.path}`);
    console.error(`        fix:     ${c.fix}`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} prerequisite${failures === 1 ? "" : "s"} missing. See fixes above.`);
  process.exit(1);
}
console.log(`\nAll ${checks.length} prerequisites in place.`);
