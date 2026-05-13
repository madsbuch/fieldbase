/**
 * Layered configuration. Sources, in priority order:
 *   1. Process env vars (DATABASE_URL, FIELDBASE_DATABASE_URL, etc.)
 *   2. The persisted config file (FIELDBASE_CONFIG_PATH or platform default)
 *   3. None — boot in "unconfigured" state; setup endpoints are the only thing live
 *
 * The dialect is inferred from the connection string scheme:
 *   - postgres://… or postgresql://…   → postgres
 *   - sqlite:./path | sqlite:/abs | sqlite::memory: → sqlite
 *
 * The CLI override `FIELDBASE_DIALECT` is still honored for parity with the
 * old deployment-style env vars and as an escape hatch for ambiguous URLs.
 */
import { modeFromEnv, resolveCapabilities, type RuntimeMode } from "@fieldbase/shared/capabilities";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface DatabaseConfig {
  dialect: "postgres" | "sqlite";
  /** Full connection string. For sqlite this is "sqlite:./path" or just the file path. */
  url: string;
}

export interface StorageConfig {
  backend: "local" | "s3";
  localPath: string;
  s3: {
    endpoint?: string;
    accessKey?: string;
    secretKey?: string;
    bucket: string;
    region: string;
  };
}

export interface PersistedConfig {
  database?: DatabaseConfig;
  storage?: StorageConfig;
  // Future: auth, model defaults
}

const DEFAULT_CONFIG_PATHS = {
  // Desktop sets FIELDBASE_CONFIG_PATH explicitly via the Tauri shell to an
  // app-data location; web defaults to ./fieldbase.config.json next to the
  // working directory (which Docker mounts on a volume if persistence matters).
  web: "./fieldbase.config.json",
  desktop: "./fieldbase.config.json",
};

export const mode: RuntimeMode = modeFromEnv(process.env);
export const capabilities = resolveCapabilities(mode);

export function configFilePath(): string {
  return process.env.FIELDBASE_CONFIG_PATH ?? DEFAULT_CONFIG_PATHS[mode.deployment];
}

function readConfigFile(): PersistedConfig {
  const path = configFilePath();
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as PersistedConfig;
  } catch (err) {
    console.error(`[config] Could not parse ${path}:`, err);
    return {};
  }
}

export function writeConfigFile(patch: PersistedConfig): void {
  const path = configFilePath();
  const merged = { ...readConfigFile(), ...patch };
  mkdirSync(dirname(resolve(path)), { recursive: true });
  writeFileSync(path, JSON.stringify(merged, null, 2));
}

/**
 * Try to derive a complete DatabaseConfig from env vars; returns null if the
 * env doesn't unambiguously specify one.
 */
function databaseFromEnv(): DatabaseConfig | null {
  const single = process.env.FIELDBASE_DATABASE_URL;
  if (single !== undefined && single !== "") return parseConnectionString(single);

  const dialectHint = process.env.FIELDBASE_DIALECT as "postgres" | "sqlite" | undefined;

  const pgUrl = process.env.DATABASE_URL;
  if (pgUrl !== undefined && pgUrl !== "") {
    return { dialect: dialectHint ?? "postgres", url: pgUrl };
  }
  const sqlitePath = process.env.SQLITE_PATH;
  if (sqlitePath !== undefined && sqlitePath !== "") {
    return { dialect: "sqlite", url: sqlitePath };
  }
  return null;
}

export function parseConnectionString(input: string): DatabaseConfig {
  const trimmed = input.trim();
  if (/^postgres(ql)?:\/\//i.test(trimmed)) return { dialect: "postgres", url: trimmed };
  if (/^sqlite:/i.test(trimmed)) return { dialect: "sqlite", url: trimmed.replace(/^sqlite:/i, "") };
  if (trimmed.endsWith(".sqlite") || trimmed.endsWith(".db") || trimmed === ":memory:") {
    return { dialect: "sqlite", url: trimmed };
  }
  throw new Error(
    `Cannot infer dialect from "${trimmed}". Use a postgres:// or sqlite: prefix, or set FIELDBASE_DIALECT.`
  );
}

/** Resolve the effective database config. Returns null if nothing is configured. */
export function resolveDatabaseConfig(): DatabaseConfig | null {
  const fromEnv = databaseFromEnv();
  if (fromEnv !== null) return fromEnv;
  const file = readConfigFile();
  return file.database ?? null;
}

/**
 * Whether any storage-related env var is set. When true, env wins and the UI
 * should treat storage as read-only (same pattern as the database config).
 */
export function storageFromEnv(): boolean {
  return (
    process.env.FIELDBASE_STORAGE !== undefined ||
    process.env.FIELDBASE_STORAGE_LOCAL_PATH !== undefined ||
    process.env.S3_ENDPOINT !== undefined ||
    process.env.S3_ACCESS_KEY !== undefined ||
    process.env.S3_SECRET_KEY !== undefined ||
    process.env.S3_BUCKET !== undefined ||
    process.env.S3_REGION !== undefined
  );
}

const DEFAULT_STORAGE: StorageConfig = {
  backend: "local",
  localPath: "./storage",
  s3: { bucket: "fieldbase", region: "us-east-1" },
};

/** Resolve the effective storage config — env vars win, then config file, then default-local. */
export function resolveStorageConfig(): StorageConfig {
  if (storageFromEnv()) {
    return {
      backend: (process.env.FIELDBASE_STORAGE ?? "local") as "local" | "s3",
      localPath: process.env.FIELDBASE_STORAGE_LOCAL_PATH ?? "./storage",
      s3: {
        endpoint: process.env.S3_ENDPOINT,
        accessKey: process.env.S3_ACCESS_KEY,
        secretKey: process.env.S3_SECRET_KEY,
        bucket: process.env.S3_BUCKET ?? "fieldbase",
        region: process.env.S3_REGION ?? "us-east-1",
      },
    };
  }
  const file = readConfigFile();
  return file.storage ?? DEFAULT_STORAGE;
}

export const config = {
  schemas: {
    systemSchema: "public",
    dataSchema: process.env.FIELDBASE_DATA_SCHEMA ?? "workspace",
    viewsSchema: process.env.FIELDBASE_VIEWS_SCHEMA ?? "fieldbase_views",
  },
  auth: {
    mode: (process.env.FIELDBASE_AUTH_MODE ?? (mode.deployment === "desktop" ? "single" : "jwt")) as
      | "single"
      | "jwt",
    jwksUrl: process.env.JWKS_URL,
    issuer: process.env.JWT_ISSUER,
  },
  models: {
    agentic: process.env.AGENT_MODEL ?? "gpt-5.4",
    gateEval: process.env.GATE_EVAL_MODEL ?? "gpt-5.4-mini",
    qualityAssessment: process.env.QUALITY_ASSESSMENT_MODEL ?? "gpt-5.4",
    cheapExtraction: process.env.CHEAP_EXTRACTION_MODEL ?? "gpt-5.4-nano",
    extraction: process.env.EXTRACTION_MODEL ?? "gpt-5.4",
    embedding: process.env.EMBEDDING_MODEL ?? "text-embedding-3-large",
    embeddingDimensions: Number(process.env.EMBEDDING_DIMENSIONS ?? 1536),
  },
} as const;
