# Собирать из корня: docker build -f apps/web/Dockerfile .
FROM node:22-slim AS build
RUN npm install -g pnpm@11.29.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @editor/web...
# Адрес api внутри сети Docker. Next запоминает его при сборке.
ARG API_URL=http://api:4000
ENV API_URL=$API_URL NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter "@editor/web^..." run --if-present build && pnpm --filter @editor/web run build

FROM node:22-slim
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone .
COPY --from=build --chown=node:node /repo/apps/web/.next/static apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
