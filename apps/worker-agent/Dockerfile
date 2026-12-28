# Собирать из корня: docker build -f apps/worker-agent/Dockerfile .
FROM node:22-alpine AS build
RUN npm install -g pnpm@11.29.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @editor/worker-agent...
RUN pnpm --filter @editor/worker-agent... run build
RUN pnpm --filter @editor/worker-agent deploy --prod --legacy /out

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out .
USER node
CMD ["node", "dist/src/main.js"]
