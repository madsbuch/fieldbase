/**
 * Render a URL to a PDF using a headless Chrome via Bun.WebView. Used by the
 * evidence-ingestion flow to snapshot web pages alongside the catalog entry.
 *
 * Capability gate: this requires a Chrome/Chromium binary on the host. The
 * web Docker image installs it, but desktop builds and bare SQLite servers
 * may not. Routes that call this should check `capabilities.urlToPdf`.
 *
 * Each phase (navigate / settle / print) has its own timeout budget so a slow
 * page doesn't eat the settle window.
 */
import { existsSync } from "node:fs";

const DEFAULT_CHROME_CANDIDATES = [
  process.env["CHROME_PATH"],
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/opt/homebrew/bin/chromium",
].filter((p): p is string => typeof p === "string" && p.length > 0);

function resolveChromePath(): string {
  for (const candidate of DEFAULT_CHROME_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    `No Chrome/Chromium binary found. Set CHROME_PATH env var or install Chrome. Checked: ${DEFAULT_CHROME_CANDIDATES.join(", ")}`
  );
}

interface PrintToPDFResult {
  data: string;
}

type ChromeBackend = { type: "chrome"; path: string; argv?: string[] };

/**
 * Structural type for `Bun.WebView`. Introduced in Bun 1.3.12 and not yet
 * exported through @types/bun, so we declare what we need locally.
 */
type WebViewInstance = {
  navigate: (url: string) => Promise<void>;
  cdp: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  close: () => Promise<void>;
  onNavigationFailed: ((ev: { url: string; errorText: string }) => void) | null;
};
type WebViewCtor = new (opts: {
  backend: ChromeBackend;
  width?: number;
  height?: number;
}) => WebViewInstance;

function getWebViewCtor(): WebViewCtor {
  const bun = Bun as unknown as { WebView?: unknown };
  const ctor = bun.WebView;
  if (typeof ctor !== "function") {
    throw new Error(
      "Bun.WebView is not available. Requires Bun >= 1.3.12. Run: bun upgrade"
    );
  }
  return ctor as WebViewCtor;
}

export interface RenderOptions {
  /** Milliseconds to wait after navigation before capturing. */
  readonly settleMs?: number;
  /** Per-phase timeout (navigate / settle / print each get this budget). */
  readonly timeoutMs?: number;
  /** Include background colors/images in the PDF. */
  readonly printBackground?: boolean;
}

const ENV_TIMEOUT_MS = Number(process.env["URL_PDF_TIMEOUT_MS"]);
const DEFAULT_TIMEOUT_MS =
  Number.isFinite(ENV_TIMEOUT_MS) && ENV_TIMEOUT_MS > 0 ? ENV_TIMEOUT_MS : 90_000;

const ENV_SETTLE_MS = Number(process.env["URL_PDF_SETTLE_MS"]);
const DEFAULT_SETTLE_MS =
  Number.isFinite(ENV_SETTLE_MS) && ENV_SETTLE_MS >= 0 ? ENV_SETTLE_MS : 2_500;

function withPhaseTimeout<T>(
  phase: string,
  url: string,
  timeoutMs: number,
  work: Promise<T>
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `URL render timed out in phase '${phase}' after ${timeoutMs}ms for ${url}`
          )
        ),
      timeoutMs
    );
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Render a URL to a PDF Uint8Array. Caller is responsible for capability
 * gating; this function will throw if no Chrome binary is found.
 */
export async function renderUrlToPdf(
  url: string,
  opts: RenderOptions = {}
): Promise<Uint8Array> {
  const settleMs = opts.settleMs ?? DEFAULT_SETTLE_MS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const printBackground = opts.printBackground ?? true;

  const chromePath = resolveChromePath();
  const WebView = getWebViewCtor();

  // Container/root environments (Fly, Docker) require --no-sandbox.
  const extraArgv = (process.env["CHROME_ARGV"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const backend: ChromeBackend =
    extraArgv.length > 0
      ? { type: "chrome", path: chromePath, argv: extraArgv }
      : { type: "chrome", path: chromePath };

  const wv: WebViewInstance = new WebView({ backend, width: 1280, height: 1024 });

  let navFailed: string | null = null;
  wv.onNavigationFailed = (ev) => {
    navFailed = `Navigation failed: ${ev.errorText} (${ev.url})`;
  };

  try {
    await withPhaseTimeout("navigate", url, timeoutMs, wv.navigate(url));
    if (navFailed !== null) throw new Error(navFailed);

    if (settleMs > 0) await Bun.sleep(settleMs);

    const result = (await withPhaseTimeout(
      "print",
      url,
      timeoutMs,
      wv.cdp("Page.printToPDF", { printBackground, preferCSSPageSize: true })
    )) as PrintToPDFResult;

    if (result === undefined || typeof result.data !== "string") {
      throw new Error("Page.printToPDF returned no data");
    }
    return Uint8Array.from(Buffer.from(result.data, "base64"));
  } finally {
    try {
      await wv.close();
    } catch {
      // ignore close errors
    }
  }
}
