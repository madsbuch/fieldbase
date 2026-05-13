/**
 * Storage abstraction. Same interface backed by either local filesystem
 * (desktop / minimal web) or an S3-compatible service (Garage/MinIO/AWS).
 *
 * Paths are slash-separated logical keys. The local backend stores them
 * under FIELDBASE_STORAGE_LOCAL_PATH; the s3 backend uses them as object keys.
 */
import { resolveStorageConfig, type StorageConfig } from "./config.ts";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";

export interface StorageBackend {
  upload(key: string, body: Uint8Array, contentType: string): Promise<void>;
  download(key: string): Promise<Uint8Array>;
  remove(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

class LocalStorage implements StorageBackend {
  private readonly base: string;
  constructor(base: string) {
    this.base = base;
    if (!existsSync(base)) mkdirSync(base, { recursive: true });
  }
  private resolve(key: string): string {
    // Defensive against path traversal in caller-supplied keys.
    if (key.includes("..")) throw new Error("Invalid storage key");
    return join(this.base, key);
  }
  async upload(key: string, body: Uint8Array): Promise<void> {
    const full = this.resolve(key);
    mkdirSync(dirname(full), { recursive: true });
    await writeFile(full, body);
  }
  async download(key: string): Promise<Uint8Array> {
    const buf = await readFile(this.resolve(key));
    return new Uint8Array(buf);
  }
  async remove(key: string): Promise<void> {
    await unlink(this.resolve(key)).catch(() => undefined);
  }
  exists(key: string): Promise<boolean> {
    return Promise.resolve(existsSync(this.resolve(key)));
  }
}

// `Bun.S3Client` is exposed on the global; the type comes from @types/bun.
// We model only the methods we use rather than pinning the full namespace
// type, which would require an `import * as Bun from "bun"` that the compiled
// sidecar evaluates differently.
interface S3ClientLike {
  write(key: string, body: Uint8Array, opts?: { type?: string }): Promise<unknown>;
  file(key: string): { arrayBuffer(): Promise<ArrayBuffer> };
  delete(key: string): Promise<unknown>;
  exists(key: string): Promise<boolean>;
}

class S3Storage implements StorageBackend {
  private readonly bucket: string;
  private readonly s3: S3ClientLike;
  constructor(cfg: StorageConfig) {
    if (
      cfg.s3.endpoint === undefined ||
      cfg.s3.accessKey === undefined ||
      cfg.s3.secretKey === undefined
    ) {
      throw new Error(
        "S3 storage selected but endpoint/accessKey/secretKey is missing. " +
          "Configure it on the settings page or via S3_* env vars."
      );
    }
    const bunGlobal = globalThis as unknown as {
      Bun: { S3Client: new (opts: Record<string, unknown>) => S3ClientLike };
    };
    this.bucket = cfg.s3.bucket;
    this.s3 = new bunGlobal.Bun.S3Client({
      bucket: this.bucket,
      endpoint: cfg.s3.endpoint,
      accessKeyId: cfg.s3.accessKey,
      secretAccessKey: cfg.s3.secretKey,
      region: cfg.s3.region,
    });
  }
  async upload(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.s3.write(key, body, { type: contentType });
  }
  async download(key: string): Promise<Uint8Array> {
    const file = this.s3.file(key);
    const buf = await file.arrayBuffer();
    return new Uint8Array(buf);
  }
  async remove(key: string): Promise<void> {
    await this.s3.delete(key);
  }
  async exists(key: string): Promise<boolean> {
    return this.s3.exists(key);
  }
}

let _backend: StorageBackend | null = null;

export function getStorage(): StorageBackend {
  if (_backend !== null) return _backend;
  const cfg = resolveStorageConfig();
  if (cfg.backend === "s3") {
    _backend = new S3Storage(cfg);
  } else {
    _backend = new LocalStorage(cfg.localPath);
  }
  return _backend;
}

/** Drop the cached backend. Call after persisting new storage config so the
 * next `getStorage()` rebuilds against the new settings. */
export function resetStorage(): void {
  _backend = null;
}

export function isStorageConfigured(): boolean {
  const cfg = resolveStorageConfig();
  if (cfg.backend === "local") return true;
  return (
    cfg.s3.endpoint !== undefined &&
    cfg.s3.accessKey !== undefined &&
    cfg.s3.secretKey !== undefined
  );
}

/** Build a transient backend from a candidate config (no caching, no persistence).
 *  Used by the settings UI to validate a configuration before saving. */
export function buildStorageBackend(cfg: StorageConfig): StorageBackend {
  if (cfg.backend === "s3") return new S3Storage(cfg);
  return new LocalStorage(cfg.localPath);
}
