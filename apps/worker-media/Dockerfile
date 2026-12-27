# Собирать из корня: docker build -f apps/worker-media/Dockerfile .
FROM node:22-trixie-slim AS build
RUN npm install -g pnpm@11.29.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @editor/worker-media...
RUN pnpm --filter @editor/worker-media... run build
RUN pnpm --filter @editor/worker-media deploy --prod --legacy /out

FROM node:22-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out .
USER node
CMD ["node", "dist/src/main.js"]
