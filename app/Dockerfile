# Fieldbase web image — single container bundling the backend (Bun/Elysia)
# and the static frontend bundle. The backend serves /api/* and the SPA from /.
#
# Build:
#   docker build -t fieldbase:latest .
# Run (Postgres on the same network):
#   docker run -p 3000:3000 \
#     -e FIELDBASE_DATABASE_URL=postgres://user:pw@db:5432/fieldbase \
#     fieldbase:latest
#
# The dialect is inferred from the connection string scheme (postgres:// or
# sqlite:). If FIELDBASE_DATABASE_URL is not set, the backend boots into the
# setup wizard and exposes only /api/setup until you configure it.
#
# Migrations are NEVER applied on startup. After first start, run:
#   docker exec <container> bun run --filter @fieldbase/backend db:migrate
# or use the Settings → Migrations page in the UI.

FROM oven/bun:1 AS build

WORKDIR /app

# Install workspace deps from root lockfile (cached layer).
COPY package.json ./
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
COPY cli/package.json ./cli/
RUN bun install --frozen-lockfile 2>/dev/null || bun install

# Sources
COPY shared ./shared
COPY backend ./backend
COPY frontend ./frontend
COPY tsconfig.base.json ./tsconfig.base.json

# Build frontend → frontend/dist
RUN cd frontend && bun run build

# Runtime image. We keep Bun (not distroless) because Bun's runtime is required
# to execute the backend; Chromium is installed for URL→PDF rendering, which is
# only used in web mode.
FROM oven/bun:1

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      chromium \
      fonts-liberation \
      fonts-noto-core \
      fonts-noto-cjk \
      fonts-noto-color-emoji \
      ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV CHROME_PATH=/usr/bin/chromium
ENV CHROME_ARGV=--no-sandbox,--disable-dev-shm-usage,--disable-gpu

WORKDIR /app
COPY --from=build /app /app

ENV FIELDBASE_DEPLOYMENT=web
ENV FIELDBASE_STATIC_DIR=/app/frontend/dist
ENV PORT=3000
EXPOSE 3000

# Serve the SPA from inside the backend by mounting a static handler that falls
# through to index.html for client-side routes (TODO: implement in backend/index.ts
# when FIELDBASE_STATIC_DIR is set).
CMD ["bun", "run", "backend/index.ts"]
