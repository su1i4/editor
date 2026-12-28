#!/usr/bin/env bash
# Запускать на сервере из корня репозитория: ./deploy/staging.sh
set -euo pipefail
cd "$(dirname "$0")/.."
compose() { docker compose -f deploy/docker-compose.staging.yml --env-file deploy/.env.staging "$@"; }

git pull --ff-only
compose build
# Копия базы до миграций. При первом запуске базы ещё нет.
if [ -n "$(compose ps -q db)" ]; then
  mkdir -p deploy/backups
  compose exec -T db pg_dump -U editor -Fc editor > "deploy/backups/$(date +%Y%m%d-%H%M%S).dump"
fi
services=(api web worker-media worker-render)
if grep -q '^COMPOSE_PROFILES=.*ai' deploy/.env.staging; then services+=(worker-ai worker-agent); else compose --profile ai rm -sf worker-ai worker-agent; fi
compose up -d --wait --remove-orphans "${services[@]}"
# Создаёт бакет, если его нет, и разрешает сайту отправлять в него файлы.
compose run --rm --no-deps api node dist/src/storage-setup.js
compose ps
