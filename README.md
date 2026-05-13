# Fieldbase

An open-source agentic data workbench. Humans and AI agents collaborate on a structured dataset: agents propose changes with evidence, humans review and approve, gates and quality rules enforce conventions.

Fieldbase ships in two shapes from the same codebase:

- **Web** — a single Docker image (Bun backend + bundled SPA) for hosted, multi-user deployments. Bring your own Postgres (or SQLite).
- **Desktop** — a Tauri app that bundles the backend as a sidecar binary. Single-user; defaults to SQLite but can point at a remote Postgres.

## Repository layout

```
fieldbase/
├── app/            ← all application code lives here (workspaces + Docker)
└── README.md       ← this file (project overview)
```

**Run every command from `app/`**, not from the repo root. The root has no `package.json` — it's an umbrella for the application plus future siblings (e.g. research notes, deployment recipes).

```bash
cd app          # always start here
bun install
bun run dev:web
```

See [app/README.md](app/README.md) for the developer guide (workspace map, scripts, testing).

## Quick start

### Web — Docker, you supply the database

```bash
# Postgres on the same network:
docker run -p 3000:3000 \
  -e FIELDBASE_DATABASE_URL=postgres://user:pw@host:5432/fieldbase \
  fieldbase:latest

# Or a local SQLite file (mount a volume so it persists):
docker run -p 3000:3000 \
  -v fieldbase-data:/data \
  -e FIELDBASE_DATABASE_URL=sqlite:/data/fieldbase.sqlite \
  fieldbase:latest
```

Open `http://localhost:3000`. On first start the UI prompts you to run database migrations — they never run automatically.

### Web — `docker compose` with bundled Postgres

```bash
cd app
docker compose up --build
open http://localhost:3000
# Then: Settings → Migrations → Run pending
```

### Desktop

```bash
cd app
bun install
cd desktop && bun run tauri:dev
```

First launch shows a setup wizard. Choose **SQLite** (default, local file in the OS app-data dir) or **Postgres** (paste a connection string). Then run migrations from the prompt that follows.

### Dev (separate processes)

```bash
cd app
bun install
docker compose up -d postgres
cd backend && cp .env.example .env && bun run dev   # :3000 (will boot in setup mode if no DB env)
cd ../frontend && bun run dev                       # :5173 (proxies /api to :3000)
```

## Configuration

The backend resolves its database connection in this order:

1. **Env var** `FIELDBASE_DATABASE_URL` — dialect is inferred from the scheme:
   - `postgres://…` or `postgresql://…` → Postgres
   - `sqlite:./path.db`, `sqlite:/abs/path`, or `sqlite::memory:` → SQLite
2. **Legacy env vars** `DATABASE_URL` / `SQLITE_PATH`
3. **Config file** at `FIELDBASE_CONFIG_PATH` (default: `./fieldbase.config.json`) — this is what the in-app setup wizard writes.

If none of the above resolve, the backend boots into **setup mode**: only `/health`, `/api/capabilities`, and `/api/setup/*` are live. Everything else returns `503` with a pointer to the setup endpoint.

### Migrations are explicit

Drizzle migrations are **never** applied on startup. To run them:

```bash
# CLI (from app/)
bun run --filter @fieldbase/backend db:migrate

# HTTP
curl -X POST http://localhost:3000/api/migrations/run

# UI
Settings → Migrations → Run pending
```

The status endpoint (`GET /api/migrations/status`) lists applied vs. pending migrations so the UI can prompt the user.

## Architecture

```
┌─────────────────────────────┐         ┌────────────────────────────────┐
│  Web deployment             │         │  Desktop deployment            │
│  (single Docker container)  │         │  (Tauri shell + sidecar)       │
│                             │         │                                │
│  ┌───────────────────────┐  │         │  ┌────────────────────────┐    │
│  │ Bun + Elysia backend  │  │         │  │ Webview (React SPA)    │    │
│  │ + SPA at /            │  │         │  └─────────┬──────────────┘    │
│  └──────────┬────────────┘  │         │            │ fetch              │
│             │                │         │            ▼                    │
│             ▼                │         │  ┌────────────────────────┐    │
│   Your Postgres/SQLite       │         │  │ Bun sidecar (same      │    │
└─────────────────────────────┘         │  │ Elysia backend code)   │    │
                                         │  │  ↓ reads config file   │    │
                                         │  │ SQLite or remote PG    │    │
                                         │  └────────────────────────┘    │
                                         └────────────────────────────────┘
```

The backend is the **same Bun + Elysia code in both shapes**. Capability flags (`shared/src/capabilities.ts`) are derived from the deployment:

| Capability        | Web   | Desktop |
|-------------------|:-----:|:-------:|
| Multi-user / JWT  | ✓     | —       |
| OAuth + remote MCP| ✓     | —       |
| Local stdio MCP   | —     | ✓       |
| Vector search     | ✓ (pgvector or sqlite-vec) | ✓ |
| S3-compatible storage | ✓ | — (local FS) |
| URL → PDF (Chromium) | ✓  | — (system browser) |

Routes that hit a disabled capability return `501` so the frontend can hide the affordance.

## Repo layout

```
fieldbase/
└── app/                   # All application code and deployment config
    ├── shared/            # Capabilities, codecs (Zod), shared types
    ├── backend/           # Bun + Elysia + Drizzle (dual-dialect)
    │   ├── src/db/        # schema.pg.ts | schema.sqlite.ts | introspect.ts | raw.ts
    │   ├── src/routes/    # HTTP endpoints (setup, migrations, data, …)
    │   ├── src/services/  # Business logic, dialect-agnostic
    │   └── src/mcp/       # MCP server (stdio + HTTP transports)
    ├── frontend/          # React 19 + Vite + Tailwind 4 SPA
    ├── desktop/           # Tauri 2 shell that spawns the Bun sidecar
    ├── cli/               # `fieldbase` CLI (Bun + Commander)
    ├── Dockerfile         # Web build: backend + frontend in one image
    └── docker-compose.yml # Postgres + Fieldbase
```

## Verifying

Everything is wired so `bun run verify` runs end-to-end:

```
cd app
bun install
bun run verify
```

That walks: typecheck (backend/frontend/shared) → lint (backend/frontend) →
backend unit tests → frontend component tests → desktop prereq checks → boot
the compiled sidecar and exercise the unconfigured API surface.

## What's ported

The MIT-licensed re-implementation covers the original platform's surface:

- **Setup + migrations** — first-run connection wizard, dialect auto-detect from
  the connection string, explicit `POST /api/migrations/run`.
- **Data** — paginated read with FK joins, row delete, entity detail with
  per-row change-request and evidence history.
- **Change requests** — create/list/approve/reject/PATCH payload, gate-eval
  hook on creation, full detail view with field-level diff and gate verdicts.
- **Evidence catalog** — CRUD, semantic search (pgvector / sqlite-vec / JS
  fallback), URL→PDF render via Bun's Chrome WebView, manual PDF upload,
  background ingestion (extract → chunk → embed → store).
- **Gates + coding rules** — CRUD plus an LLM tool-using gate evaluator built
  on a typed agent-runner with schema introspection, SQL exec, evidence search.
- **Enrichment** — user-authored JS scripts executed in a QuickJS WASM sandbox
  with curated APIs (`getRow`, `propose`, `geocode`, `log`); auto-accepted CRs
  for trusted writes.
- **Quality assessment** — schema and routes in place; LLM agent loop is the
  next iteration.
- **OAuth 2.1 + PKCE** — dynamic client registration, consent screen, token
  endpoint with `authorization_code` and `client_credentials` grants, automatic
  auth-code purge.
- **MCP** — HTTP transport with bearer-token auth on web, stdio bridge on
  desktop. Tool surface covers schema, SQL, codebook, views, evidence search,
  evidence creation, and change-request proposals.
- **Capability gating** — every route that needs a server-only feature returns
  `501` on desktop and the UI hides the affordance from `/api/capabilities`.

## License

MIT — see `LICENSE`.
