/**
 * Enrichment-script executor. Runs user-authored JavaScript inside a QuickJS
 * WASM sandbox with no network/filesystem access, a strict timeout, and a
 * curated `instance` API surface from `enrichment-apis/`. The script may call
 * `instance.propose({ updates })` to create an auto-accepted change request
 * against the row it was invoked for.
 *
 * Capability: requires the `@jitl/quickjs-ng-wasmfile-release-asyncify` WASM
 * module — bundled by Bun for both dev and the compiled sidecar binary.
 */
import { buildInstanceAPIs } from "../enrichment-apis/index.ts";
import { createAutoAcceptedCR } from "./auto-accept-cr.ts";

/**
 * QuickJS-ng's WASM module loads from a path relative to its package install
 * dir; `bun build --compile` embeds packaged files under `/$bunfs/` but the
 * path resolution in the WASM init code doesn't account for that. Importing
 * eagerly therefore crashes the sidecar at startup with an ENOENT.
 *
 * We defer the load until the first script actually runs — at that point the
 * runtime has had a chance to set up the bunfs mounts.
 */
type LoadedQuickJs = Awaited<ReturnType<typeof loadModule>>;

async function loadModule() {
  const [{ default: variant }, { loadAsyncQuickJs }] = await Promise.all([
    import("@jitl/quickjs-ng-wasmfile-release-asyncify"),
    import("@sebastianwessel/quickjs"),
  ]);
  return loadAsyncQuickJs(variant);
}

let quickJsPromise: Promise<LoadedQuickJs> | null = null;

function getQuickJs(): Promise<LoadedQuickJs> {
  if (quickJsPromise === null) quickJsPromise = loadModule();
  return quickJsPromise;
}

function resetQuickJs(): void {
  quickJsPromise = null;
}

export interface ScriptExecutionResult {
  readonly proposed: boolean;
  readonly crId?: number;
  readonly error?: string;
  readonly logs: string[];
}

export interface SandboxResult {
  readonly ok: boolean;
  readonly error?: string;
}

/**
 * Run a script inside the QuickJS sandbox with arbitrary env bindings.
 * No DB dependency — exported so unit tests can exercise the sandbox alone.
 */
export async function runInSandbox(
  script: string,
  env: Record<string, unknown>,
  options?: { executionTimeout?: number }
): Promise<SandboxResult> {
  let quickJs: Awaited<typeof quickJsPromise>;
  try {
    quickJs = await getQuickJs();
  } catch {
    resetQuickJs();
    quickJs = await getQuickJs();
  }
  const { runSandboxed } = quickJs;

  const wrappedScript = `
const instance = {
  getRow: env.getRow,
  propose: env.propose,
  geocode: env.geocode,
  log: env.log,
};

const __main = async () => {
${script}
};

export default await __main();
`;

  let result: { ok: boolean; error?: { message?: string } };
  try {
    result = await runSandboxed(
      async ({ evalCode }) => evalCode(wrappedScript),
      {
        allowFetch: false,
        allowFs: false,
        executionTimeout: options?.executionTimeout ?? 30_000,
        env,
      }
    );
  } catch (err) {
    // WASM crash (OOM, stack overflow). Reset the module for the next call.
    resetQuickJs();
    return {
      ok: false,
      error: err instanceof Error ? err.message : "WASM runtime crash",
    };
  }

  if (!result.ok) {
    return { ok: false, error: result.error?.message ?? "Unknown script error" };
  }
  return { ok: true };
}

export async function executeEnrichmentScript(
  script: string,
  row: Record<string, unknown>,
  table: string,
  rowId: number
): Promise<ScriptExecutionResult> {
  const logs: string[] = [];
  let proposed = false;
  let crId: number | undefined;

  const apis = buildInstanceAPIs(
    row,
    table,
    rowId,
    async (fields) => {
      const result = await createAutoAcceptedCR(
        "UPDATE",
        table,
        rowId,
        fields,
        "Enrichment rule auto-update"
      );
      proposed = true;
      crId = result.crId;
      return { crId: result.crId };
    },
    (message) => {
      logs.push(String(message));
    }
  );

  const sandboxResult = await runInSandbox(script, {
    getRow: apis.getRow,
    propose: apis.propose,
    geocode: apis.geocode,
    log: apis.log,
  });

  if (!sandboxResult.ok) {
    const base: ScriptExecutionResult = { proposed, logs };
    return crId === undefined
      ? sandboxResult.error === undefined
        ? base
        : { ...base, error: sandboxResult.error }
      : sandboxResult.error === undefined
        ? { ...base, crId }
        : { ...base, crId, error: sandboxResult.error };
  }
  return crId === undefined ? { proposed, logs } : { proposed, crId, logs };
}
