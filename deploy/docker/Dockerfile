FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund --maxsockets=6 --prefer-offline

FROM deps AS ui
COPY index.html vite.config.js tsconfig.json ./
COPY server/*.js server/*.ts ./server/
COPY web ./web
COPY public ./public
RUN npm run build

FROM node:24-bookworm-slim AS inference
WORKDIR /app/server/local
COPY server/local/package*.json ./
# The Windows launcher pins win-x64. Select the Linux CPU package from the same lock.
RUN sed -i 's|@node-llama-cpp/win-x64": "|@node-llama-cpp/linux-x64": "|1' package.json && \
    sed -i '0,/@node-llama-cpp\/win-x64"/s//\@node-llama-cpp\/linux-x64"/' package-lock.json && \
    npm ci --omit=optional --ignore-scripts --no-fund --no-audit && test -d node_modules/@node-llama-cpp/linux-x64

FROM caddy:2-alpine AS gateway
COPY deploy/gateway/Caddyfile /etc/caddy/Caddyfile
COPY --from=ui /app/dist /srv

FROM node:24-bookworm-slim AS api
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=deps /app/node_modules ./node_modules
COPY --from=inference /app/server/local/node_modules ./server/local/node_modules
COPY package.json ./
COPY server ./server
COPY migrations ./migrations
COPY scripts/server-*.js ./scripts/
COPY deploy/docker/*.js ./deploy/docker/
RUN node -e "Promise.all(['pg','sharp','@livekit/rtc-node','sherpa-onnx-node'].map(m=>import(m)));require('child_process').execFileSync(require('@ffmpeg-installer/ffmpeg').path,['-version'])"
USER node
CMD ["node","server/main.js"]
