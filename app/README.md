# Fieldbase — Application Workspace

This directory holds the full Fieldbase application: backend, frontend, desktop shell, CLI, shared types, and the Docker/Compose deployment recipes. It is a Bun workspace root.

**All commands in this guide assume you are inside `app/`.**

```bash
cd app
bun install
```

## Workspace map

```
app/
├── shared/            # Capabilities, codecs (Zod), types shared by all workspaces
├── backend/           # Bun + Elysia + Drizzle (dual-dialect Postgres / SQLite)
│   ├── src/db/        # schema.pg.ts | schema.sqlite.ts | introspect.ts | raw.ts
│   ├── src/routes/    # HTTP endpoints
│   ├── src/services/  # Business logic, dialect-agnostic
│   └── src/mcp/       # MCP server (stdio + HTTP)
├── frontend/          # React 19 + Vite + Tailwind 4 SPA
├── desktop/           # Tauri 2 shell that spawns the Bun backend as a sidecar
│   └── src-tauri/     # Rust crate + Tauri config
├── cli/               # `fieldbase` CLI (Bun + Commander)
├── scripts/           # Cross-workspace helper scripts (prereq + smoke tests)
├── Dockerfile         # Web build: backend + frontend in one image
├── docker-compose.yml # Postgres + Fieldbase for local dev
├── package.json       # Workspace root — all `bun run ...` scripts live here
├── tsconfig.base.json # Shared compiler options; extended by each workspace
└── bunfig.toml
```

Package names use the `@fieldbase/<workspace>` scope, e.g. `@fieldbase/backend`, `@fieldbase/shared`. Cross-workspace imports use `workspace:*` in `package.json`.

## Common commands

All run from `app/`:

| Command | What it does |
|---|---|
| `bun install` | Install dependencies for every workspace |
| `bun run dev:web` | Backend (`:3000`) and frontend (`:5173`) in parallel |
| `bun run dev:backend` | Backend only |
| `bun run dev:frontend` | Frontend only |
| `bun run dev:desktop` | Tauri dev (spawns the sidecar) |
| `bun run build:web` | Production build of backend + frontend |
| `bun run build:desktop` | Tauri release build (signs & bundles) |
| `bun run build:docker` | `docker build -t fieldbase:latest .` |
| `bun run typecheck` | Typecheck shared + backend + frontend |
| `bun run lint` | ESLint backend + frontend |
| `bun run test` | Backend unit tests |
| `bun run test:frontend` | Frontend component tests (Vitest) |
| `bun run verify` | Full pre-flight: typecheck → lint → tests → desktop prereqs → sidecar smoke |

Filtered single-workspace scripts use Bun's `--filter`:

```bash
bun run --filter @fieldbase/backend db:migrate
bun run --filter @fieldbase/backend build:sidecar
bun run --filter @fieldbase/frontend build
```

## First-run sanity check

After cloning:

```bash
cd app
bun install
bun run typecheck         # should finish silently
bun run dev:backend       # should print "booting in setup mode" on :3000
```

If `dev:backend` fails with `EADDRINUSE`, another process holds the port — typically a prior `bun --watch` you forgot to stop:

```bash
lsof -ti :3000 | xargs kill   # macOS / Linux
```

## Backend boot modes

The backend resolves its database connection in this order:

1. `FIELDBASE_DATABASE_URL` (scheme decides dialect: `postgres://…` or `sqlite:…`)
2. Legacy: `DATABASE_URL` / `SQLITE_PATH`
3. Config file at `FIELDBASE_CONFIG_PATH` (default `./fieldbase.config.json`) — written by the in-app setup wizard

If none resolve, the backend boots into **setup mode**: only `/health`, `/api/capabilities`, and `/api/setup/*` are live. Everything else returns `503` pointing to the setup endpoint.

Migrations never run on startup. Trigger them with:

```bash
bun run --filter @fieldbase/backend db:migrate   # from app/
curl -X POST http://localhost:3000/api/migrations/run
# or: Settings → Migrations → Run pending  (in the UI)
```

## Web deployment (Docker)

```bash
cd app
docker compose up --build           # bundled Postgres + Fieldbase
open http://localhost:3000
# then: Settings → Migrations → Run pending
```

Or against a Postgres you already operate:

```bash
docker build -t fieldbase:latest .  # from app/
docker run -p 3000:3000 \
  -e FIELDBASE_DATABASE_URL=postgres://user:pw@host:5432/fieldbase \
  fieldbase:latest
```

The Dockerfile's build context is `app/` — do not run `docker build` from the repo root.

## Desktop deployment (Tauri)

```bash
cd app
bun install
bun run dev:desktop
```

First launch shows a setup wizard. Pick **SQLite** (default, local file in the OS app-data dir) or **Postgres** (connection string).

Release build:

```bash
bun run verify:prereqs:build        # icons + sidecar binary present?
bun run build:desktop
```

## Capability flags

The same backend powers both web and desktop. Per-deployment differences live behind capability flags declared in [`shared/src/capabilities.ts`](shared/src/capabilities.ts) and surfaced via `GET /api/capabilities`:

| Capability | Web | Desktop |
|---|:---:|:---:|
| Multi-user / JWT | ✓ | — |
| OAuth + remote MCP | ✓ | — |
| Local stdio MCP | — | ✓ |
| Vector search | ✓ (pgvector or sqlite-vec) | ✓ |
| S3-compatible storage | ✓ | — (local FS) |
| URL → PDF (Chromium) | ✓ | — (system browser) |

Routes that hit a disabled capability return `501`; the frontend hides the corresponding affordances.

## Troubleshooting

**`bun: command not found`** — Install Bun: `curl -fsSL https://bun.sh/install | bash`.

**`Cannot find module '@fieldbase/shared'`** — You ran a script from inside a workspace before `bun install` from `app/`. Run `cd .. && bun install`.

**`EADDRINUSE` on `:3000` or `:5173`** — A prior `bun --watch` or `vite` is still alive. Kill it:
```bash
lsof -ti :3000 :5173 | xargs kill
```

**Tauri dev fails with "sidecar not found"** — Run `bun run verify:prereqs` and follow the printed fix. Most often you need `bun run --filter @fieldbase/backend build:sidecar`.

**Tauri build fails with `failed to read plugin permissions` pointing at a path that doesn't exist** — Stale cargo cache from before the workspace was moved/renamed. Clear it:
```bash
rm -rf desktop/src-tauri/target desktop/src-tauri/gen
```
Both directories are gitignored; cargo will rebuild on the next run (5–10 minutes from cold).

**`docker build .` fails from the repo root** — The Dockerfile lives in `app/`. Either `cd app && docker build .` or `docker build app/`.
