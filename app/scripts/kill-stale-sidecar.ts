#!/usr/bin/env bun
/**
 * Kill any process bound to the Tauri sidecar's dev port (33125). Use after a
 * dirty `tauri:dev` exit when EADDRINUSE prevents the new sidecar from
 * binding.
 *
 *   bun run desktop:kill-stale
 *
 * macOS and Linux use `lsof -ti :<port>`; Windows uses `netstat -ano`.
 */
import { spawnSync } from "node:child_process";

const PORT = 33125;

function listPids(): number[] {
  if (process.platform === "win32") {
    const out = spawnSync("netstat", ["-ano"], { encoding: "utf8" }).stdout ?? "";
    const pids = new Set<number>();
    for (const line of out.split("\n")) {
      if (line.includes(`:${PORT} `) && line.toUpperCase().includes("LISTENING")) {
        const parts = line.trim().split(/\s+/);
        const pid = Number(parts[parts.length - 1]);
        if (Number.isFinite(pid)) pids.add(pid);
      }
    }
    return [...pids];
  }
  const out = spawnSync("lsof", ["-ti", `:${PORT}`], { encoding: "utf8" }).stdout ?? "";
  return out
    .split("\n")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
}

const pids = listPids();
if (pids.length === 0) {
  console.log(`No process bound to :${PORT}.`);
  process.exit(0);
}

console.log(`Killing ${pids.length} process(es) on :${PORT}: ${pids.join(", ")}`);
for (const pid of pids) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/F", "/PID", String(pid)]);
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch (err) {
      console.error(`  could not SIGTERM ${pid}:`, (err as Error).message);
    }
  }
}

// Wait briefly and check again — if anything's still up, send SIGKILL.
await new Promise((r) => setTimeout(r, 400));
const remaining = listPids();
if (remaining.length > 0 && process.platform !== "win32") {
  console.log(`Still alive after SIGTERM — sending SIGKILL: ${remaining.join(", ")}`);
  for (const pid of remaining) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // process may have died between check and kill — ignore
    }
  }
}
console.log("Done.");
