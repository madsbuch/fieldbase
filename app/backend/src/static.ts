/**
 * SPA static-file handler for the web Docker image. When FIELDBASE_STATIC_DIR
 * is set we serve files from that directory; unknown paths fall back to
 * index.html so client-side routing works on hard reload.
 */
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const dir = process.env.FIELDBASE_STATIC_DIR;

const mime: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

export async function tryServeStatic(pathname: string): Promise<Response | null> {
  if (dir === undefined || dir === "") return null;
  if (pathname.startsWith("/api/") || pathname === "/health" || pathname === "/mcp" || pathname.startsWith("/oauth/") || pathname.startsWith("/.well-known/")) {
    return null;
  }
  const safe = normalize(pathname).replace(/^\/+/, "");
  const direct = join(dir, safe);
  if (safe !== "" && existsSync(direct) && statSync(direct).isFile()) {
    return new Response(await readFile(direct), {
      headers: { "Content-Type": mime[extname(direct).toLowerCase()] ?? "application/octet-stream" },
    });
  }
  // SPA fallback.
  const index = join(dir, "index.html");
  if (existsSync(index)) {
    return new Response(await readFile(index), { headers: { "Content-Type": "text/html" } });
  }
  return null;
}
