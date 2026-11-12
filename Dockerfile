# syntax=docker/dockerfile:1

# =============================================================================
# Stage 1 — builder: install all deps, compile TS -> dist, then drop dev deps.
# =============================================================================
FROM node:22-slim AS builder
WORKDIR /app

# Install deps against the lockfile first (better layer caching).
COPY package.json package-lock.json ./
RUN npm ci

# Compile.
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Strip dev dependencies so we copy a lean node_modules into the runtime image.
RUN npm prune --omit=dev

# =============================================================================
# Stage 2 — runtime: minimal image that runs the compiled server.
# =============================================================================
FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Headless Chromium for PDF rendering (PO/PI, and the other printed documents as they move
# back here). `puppeteer-core` bundles no browser on purpose — this is the browser, installed
# from Debian so it is patched by the distro rather than pinned to whatever a package manager
# downloaded once.
#
# The font packages are not optional: without them Chromium renders tofu for anything outside
# its built-in set, and the rupee sign on an INR purchase order is the first casualty.
#
# They stay required even once a document embeds its own web fonts. An embedded face covers the
# subset it ships — Latin, in practice — so any glyph outside it still comes from the system,
# and ₹ is outside it. "The fonts are in package.json now" is not a reason to drop these.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      chromium \
      fonts-liberation \
      fonts-dejavu-core \
      fonts-noto-core \
 && rm -rf /var/lib/apt/lists/*
ENV CHROMIUM_PATH=/usr/bin/chromium

# RDS global CA bundle, baked in so verified TLS works out of the box.
# Set PGSSL=true and PGSSL_CA=./certs/global-bundle.pem at runtime to use it.
ADD https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem \
    ./certs/global-bundle.pem

# App artifacts only — source and dev deps stay out of the final image.
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY migrations ./migrations
COPY package.json ./

# Run as the unprivileged built-in `node` user.
RUN chown -R node:node /app
USER node

EXPOSE 3000

# Liveness via the app's own /health route (Node 22 has global fetch — no curl needed).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# The server connects to the DB on boot and fails fast if it can't.
CMD ["node", "dist/server.js"]
