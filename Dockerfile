# syntax=docker/dockerfile:1

FROM node:24-alpine AS base

# Static ffmpeg/ffprobe 9.0.2 (musl, amd64 + arm64). Alpine's ffmpeg package was older than 8.0
# and could not decode animated WebP (WAN's clip format). Pinned tag + digest — bump both together.
FROM mwader/static-ffmpeg:9.0.2@sha256:7d9bdaaf887f7e6ce6151f67325c344074b5ff1fb75316011c3376503e449a7b AS ffmpeg

FROM base AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY package.json package-lock.json ./
# Full install: Next build needs TypeScript. HUSKY=0 skips the prepare hook
# (husky is a devDependency and is not on PATH with a partial install).
ENV HUSKY=0
RUN npm ci

# The picture check's model, shipped with the image (scripts/fetch-picture-check-model.mjs): the
# files in git and the weights from our pinned release asset, each checked against its pin
# (src/lib/adult/nudity-model-pins.ts) — anything else stops the build. Its own stage with only
# what it needs, and fixed file times, so its layer stays the same from one release to the next.
# PICTURE_CHECK_MODEL_FROM: another source for the weights (a local build); the pins still apply.
FROM base AS picture-check-model
WORKDIR /src
ARG PICTURE_CHECK_MODEL_FROM=
COPY scripts/fetch-picture-check-model.mjs scripts/
COPY src/lib/adult/nudity-model-pins.ts src/lib/adult/
COPY models/picture-check models/picture-check
RUN node scripts/fetch-picture-check-model.mjs --dest /picture-check-model \
  ${PICTURE_CHECK_MODEL_FROM:+--from "$PICTURE_CHECK_MODEL_FROM"}

FROM base AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV HUSKY=0
# Release builds must not carry the e2e flag (scripts/check-release-env.mjs).
RUN node scripts/check-release-env.mjs && npm run build

FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=47832
# Auth is runtime-only — do not bake PROMPT_AUTH_ENABLED into the image.
# For non-LAN publish use compose --profile exposed or pass -e PROMPT_AUTH_ENABLED=true.
ENV HOSTNAME=0.0.0.0

# Server film Cut (H.264/AAC) — browser MediaRecorder remains the fallback.
# font-dejavu: drawtext needs a font file for Cut title cards and captions.
RUN apk add --no-cache font-dejavu \
  && addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs \
  && mkdir -p /data && chown nextjs:nodejs /data

# Static ffmpeg (libx264, aac, libwebp + animated WebP decode, drawtext/freetype, xfade).
COPY --from=ffmpeg /ffmpeg /ffprobe /usr/local/bin/
ENV FFMPEG_PATH=/usr/local/bin/ffmpeg

# Server storage (Cast, gallery, settings, gallery-media originals). Mount a volume here.
ENV PROMPT_DATA_DIR=/data

# Read-only to the server (owned by root): the only copy it reads — never downloaded at run time.
COPY --link --from=picture-check-model /picture-check-model /app/picture-check-model
ENV CASTCUT_NUDITY_BUNDLED_MODEL_DIR=/app/picture-check-model

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs

EXPOSE 47832

CMD ["node", "server.js"]
