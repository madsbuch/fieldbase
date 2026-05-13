/**
 * REST surface for the pluggable token-provider system.
 *
 *   GET    /api/token-providers/kinds          — what provider kinds exist + their config schemas
 *   GET    /api/token-providers                 — list configured providers (secrets redacted)
 *   GET    /api/token-providers/:id             — single provider
 *   POST   /api/token-providers                 — create
 *   PUT    /api/token-providers/:id             — update (secrets sent as "••••" are kept)
 *   DELETE /api/token-providers/:id             — delete
 *   POST   /api/token-providers/test            — dry-run config against the adapter
 *   GET    /api/token-providers/:id/usage       — # of loops referencing this provider
 */
import { Elysia, t } from "elysia";
import {
  create,
  discoverModels,
  getOne,
  listAll,
  listKinds,
  loopsUsingProvider,
  modelsForProvider,
  remove,
  testConfig,
  update,
} from "../services/token-provider.service.ts";

export const tokenProviderRoutes = new Elysia({ prefix: "/api/token-providers" })
  .get("/kinds", () => listKinds())
  .get("/", () => listAll())
  .get(
    "/:id",
    async ({ params }) => {
      const provider = await getOne(Number(params.id));
      if (provider === null) throw new Error("Token provider not found");
      return provider;
    },
    { params: t.Object({ id: t.String() }) },
  )
  .post(
    "/",
    ({ body }) => create(body),
    {
      body: t.Object({
        name: t.String({ minLength: 1 }),
        kind: t.String({ minLength: 1 }),
        config: t.Record(t.String(), t.Any()),
        defaultModel: t.Optional(t.Union([t.String(), t.Null()])),
        enabled: t.Optional(t.Boolean()),
        isDefault: t.Optional(t.Boolean()),
      }),
    },
  )
  .put(
    "/:id",
    ({ params, body }) => update(Number(params.id), body),
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        name: t.Optional(t.String()),
        config: t.Optional(t.Record(t.String(), t.Any())),
        defaultModel: t.Optional(t.Union([t.String(), t.Null()])),
        enabled: t.Optional(t.Boolean()),
        isDefault: t.Optional(t.Boolean()),
      }),
    },
  )
  .post(
    "/discover-models",
    ({ body }) => discoverModels(body.kind, body.config, body.existingId),
    {
      body: t.Object({
        kind: t.String(),
        config: t.Record(t.String(), t.Any()),
        existingId: t.Optional(t.Number()),
      }),
    },
  )
  .delete(
    "/:id",
    ({ params }) => remove(Number(params.id)),
    { params: t.Object({ id: t.String() }) },
  )
  .post(
    "/test",
    ({ body }) => testConfig(body.kind, body.config, body.existingId),
    {
      body: t.Object({
        kind: t.String(),
        config: t.Record(t.String(), t.Any()),
        existingId: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    "/:id/usage",
    async ({ params }) => ({ loops: await loopsUsingProvider(Number(params.id)) }),
    { params: t.Object({ id: t.String() }) },
  )
  .get(
    "/:id/models",
    ({ params }) => modelsForProvider(Number(params.id)),
    { params: t.Object({ id: t.String() }) },
  );
