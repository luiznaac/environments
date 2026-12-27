#!/bin/sh
# Entrypoint for a root image: apply migrations when declared, then start the backend.
# `APP_CMD` is the backend start command from the stack's `instantiate.runtime.command`;
# `MIGRATE_CMD` is its optional `instantiate.runtime.migrate`, run under `set -e` so a failed
# migration aborts the container instead of serving against a stale database. A paired image
# sets `PAIR=1` to run the backend in the background and hand the foreground to nginx.
set -e

if [ -z "${APP_CMD}" ]; then
  echo "APP_CMD is not set — the runtime expects the backend start command" >&2
  exit 1
fi

if [ -n "${MIGRATE_CMD}" ]; then
  echo "applying database migrations..."
  sh -c "${MIGRATE_CMD}"
fi

if [ "${PAIR:-0}" = "1" ]; then
  sh -c "${APP_CMD}" &
  exec nginx -g 'daemon off;'
fi

exec sh -c "${APP_CMD}"
