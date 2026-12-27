# Собирать из корня: docker build -f apps/worker-render/Dockerfile .
# Google Chrome для Linux бывает только под x86-64: нужны его кодеки H.264 и AAC, в Chromium их нет.
FROM --platform=linux/amd64 node:22-trixie-slim AS build
RUN npm install -g pnpm@11.29.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @editor/worker-render...
RUN pnpm --filter @editor/worker-render... run build
RUN pnpm --filter @editor/worker-render deploy --prod --legacy /out

FROM --platform=linux/amd64 node:22-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
  && curl -fsSLo /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
  && apt-get install -y --no-install-recommends /tmp/chrome.deb && rm -rf /tmp/chrome.deb /var/lib/apt/lists/*
ENV NODE_ENV=production CHROME_PATH=/usr/bin/google-chrome-stable
WORKDIR /app
COPY --from=build --chown=node:node /out .
USER node
CMD ["node", "dist/src/main.js"]
