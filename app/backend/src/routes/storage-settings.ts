/**
 * Storage settings endpoints.
 *
 *   GET  /api/storage         → current effective storage config (redacted)
 *   PUT  /api/storage         → persist a new storage config + reset backend
 *   POST /api/storage/test    → probe a candidate config (no persist)
 */
import { Elysia, t } from "elysia";
import {
  getStorageSettings,
  testStorageSettings,
  updateStorageSettings,
} from "../services/storage-settings.service.ts";

// Schemas accept `string | null | undefined` for credential fields so the UI
// can: send a fresh value, send null to explicitly clear, or omit the field
// entirely to leave it untouched (so users don't have to retype the secret on
// every save).
const s3Patch = t.Optional(
  t.Object({
    endpoint: t.Optional(t.Union([t.String(), t.Null()])),
    accessKey: t.Optional(t.Union([t.String(), t.Null()])),
    secretKey: t.Optional(t.Union([t.String(), t.Null()])),
    bucket: t.Optional(t.String()),
    region: t.Optional(t.String()),
  })
);

const patchBody = t.Object({
  backend: t.Optional(t.Union([t.Literal("local"), t.Literal("s3")])),
  localPath: t.Optional(t.String()),
  s3: s3Patch,
});

export const storageSettingsRoutes = new Elysia({ prefix: "/api/storage" })
  .get("/", () => getStorageSettings())
  .put(
    "/",
    ({ body }) => updateStorageSettings(body),
    { body: patchBody }
  )
  .post(
    "/test",
    ({ body }) => testStorageSettings(body),
    { body: patchBody }
  );
