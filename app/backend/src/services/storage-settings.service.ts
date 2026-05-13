/**
 * Storage settings flow — read/write the persisted storage config used by the
 * file-storage layer (local FS vs S3-compatible object store).
 *
 * Env vars win over the persisted config; when any FIELDBASE_STORAGE / S3_*
 * env var is set, the UI is read-only (same pattern as the database config).
 */
import { existsSync, readFileSync } from "node:fs";
import {
  configFilePath,
  resolveStorageConfig,
  storageFromEnv,
  writeConfigFile,
  type PersistedConfig,
  type StorageConfig,
} from "../config.ts";
import { buildStorageBackend, resetStorage } from "../storage.ts";

function persistedStoragePresent(): boolean {
  const path = configFilePath();
  if (!existsSync(path)) return false;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as PersistedConfig;
    return parsed.storage !== undefined;
  } catch {
    return false;
  }
}

export interface PublicStorageConfig {
  backend: "local" | "s3";
  localPath: string;
  s3: {
    endpoint: string | null;
    bucket: string;
    region: string;
    /** Whether an access/secret key is configured. The actual values are never returned. */
    hasCredentials: boolean;
  };
  source: "env" | "file" | "default";
}

export interface StorageSettingsState {
  config: PublicStorageConfig;
  /** True when env vars own the config and the UI should be read-only. */
  envManaged: boolean;
}

export function getStorageSettings(): StorageSettingsState {
  const cfg = resolveStorageConfig();
  const envManaged = storageFromEnv();
  return {
    config: redact(cfg, envManaged),
    envManaged,
  };
}

function redact(cfg: StorageConfig, envManaged: boolean): PublicStorageConfig {
  const source: PublicStorageConfig["source"] = envManaged
    ? "env"
    : persistedStoragePresent()
      ? "file"
      : "default";
  return {
    backend: cfg.backend,
    localPath: cfg.localPath,
    s3: {
      endpoint: cfg.s3.endpoint ?? null,
      bucket: cfg.s3.bucket,
      region: cfg.s3.region,
      hasCredentials:
        cfg.s3.accessKey !== undefined && cfg.s3.secretKey !== undefined,
    },
    source,
  };
}

/**
 * Update the input shape from the API. All fields optional so the UI can send
 * partial patches (e.g. flip backend without re-typing every S3 field).
 */
export interface StorageSettingsPatch {
  backend?: "local" | "s3";
  localPath?: string;
  s3?: {
    endpoint?: string | null;
    accessKey?: string | null;
    secretKey?: string | null;
    bucket?: string;
    region?: string;
  };
}

function mergePatch(current: StorageConfig, patch: StorageSettingsPatch): StorageConfig {
  const next: StorageConfig = {
    backend: patch.backend ?? current.backend,
    localPath: patch.localPath ?? current.localPath,
    s3: {
      endpoint: current.s3.endpoint,
      accessKey: current.s3.accessKey,
      secretKey: current.s3.secretKey,
      bucket: patch.s3?.bucket ?? current.s3.bucket,
      region: patch.s3?.region ?? current.s3.region,
    },
  };
  if (patch.s3 !== undefined) {
    // Allow explicit null to clear; undefined means "leave as-is".
    if (patch.s3.endpoint !== undefined) {
      next.s3.endpoint = patch.s3.endpoint ?? undefined;
    }
    if (patch.s3.accessKey !== undefined) {
      next.s3.accessKey = patch.s3.accessKey ?? undefined;
    }
    if (patch.s3.secretKey !== undefined) {
      next.s3.secretKey = patch.s3.secretKey ?? undefined;
    }
  }
  return next;
}

function validate(cfg: StorageConfig): void {
  if (cfg.backend === "s3") {
    if (
      cfg.s3.endpoint === undefined ||
      cfg.s3.endpoint === "" ||
      cfg.s3.accessKey === undefined ||
      cfg.s3.accessKey === "" ||
      cfg.s3.secretKey === undefined ||
      cfg.s3.secretKey === "" ||
      cfg.s3.bucket === ""
    ) {
      throw new Error("S3 backend requires endpoint, access key, secret key, and bucket.");
    }
  } else {
    if (cfg.localPath === "") throw new Error("Local backend requires a non-empty path.");
  }
}

export function updateStorageSettings(patch: StorageSettingsPatch): StorageSettingsState {
  if (storageFromEnv()) {
    throw new Error("Storage config is set via env vars; edit the environment instead.");
  }
  const next = mergePatch(resolveStorageConfig(), patch);
  validate(next);
  writeConfigFile({ storage: next });
  // Drop the cached backend so subsequent reads/writes hit the new config.
  resetStorage();
  return getStorageSettings();
}

/**
 * Validate a candidate storage config by performing a round-trip write/read/delete
 * against a temporary key. Never persists. Returns ok or a structured error.
 */
export async function testStorageSettings(
  patch: StorageSettingsPatch
): Promise<{ ok: true } | { ok: false; error: string }> {
  let cfg: StorageConfig;
  try {
    cfg = mergePatch(resolveStorageConfig(), patch);
    validate(cfg);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  try {
    const backend = buildStorageBackend(cfg);
    const probeKey = `_fieldbase/_storage-probe-${Date.now()}.txt`;
    const body = new TextEncoder().encode("fieldbase storage probe");
    await backend.upload(probeKey, body, "text/plain");
    const got = await backend.download(probeKey);
    await backend.remove(probeKey);
    if (got.length !== body.length) {
      return { ok: false, error: "Round-trip size mismatch on probe object." };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
