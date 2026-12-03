#!/usr/bin/env bash
set -Eeuo pipefail

if [ "$#" -ne 5 ]; then
  echo "Usage: deploy-compose-remote.sh <commit> <api-image> <migrator-image> <web-image> <directory>" >&2
  exit 2
fi

commit="$1"
api_image="$2"
migrator_image="$3"
web_image="$4"
deployment_directory="$5"

if [[ ! "$commit" =~ ^[0-9a-f]{40}$ ||
      ! "$api_image" =~ ^[a-zA-Z0-9._:/-]+$ ||
      ! "$migrator_image" =~ ^[a-zA-Z0-9._:/-]+$ ||
      ! "$web_image" =~ ^[a-zA-Z0-9._:/-]+$ ||
      ! "$deployment_directory" =~ ^/[a-zA-Z0-9._/-]+$ ]]; then
  echo "Deployment arguments contain an invalid value." >&2
  exit 2
fi

compose_file="$deployment_directory/compose.prod-like.yml"
environment_file="$deployment_directory/.env.production"
if [ ! -f "$compose_file" ] || [ ! -f "$environment_file" ]; then
  echo "The protected deployment directory is missing its Compose file or environment file." >&2
  exit 1
fi

compose=(docker compose --project-name campuspulse --env-file "$environment_file" --file "$compose_file")

running_image() {
  local service="$1"
  local container_id
  container_id="$("${compose[@]}" ps --all --quiet "$service")"
  if [ -z "$container_id" ]; then
    return 1
  fi
  docker inspect --format '{{.Config.Image}}' "$container_id"
}

old_api_image="$(running_image api)" || {
  echo "No previous API image is available for automatic rollback." >&2
  exit 1
}
old_migrator_image="$(running_image migrate)" || {
  echo "No previous migration image is available for automatic rollback." >&2
  exit 1
}
old_web_image="$(running_image web)" || {
  echo "No previous web image is available for automatic rollback." >&2
  exit 1
}

rollback() {
  status=$?
  if [ "$status" -eq 0 ]; then
    return
  fi

  trap - EXIT
  echo "Deployment failed; restoring the previous application images." >&2
  API_IMAGE="$old_api_image" \
    MIGRATOR_IMAGE="$old_migrator_image" \
    WEB_IMAGE="$old_web_image" \
    "${compose[@]}" up --detach --wait --no-build --force-recreate api web || {
      echo "Automatic rollback failed; keep the origin out of service and follow the recovery runbook." >&2
    }
  exit "$status"
}
trap rollback EXIT

echo "Pulling immutable images for commit $commit."
API_IMAGE="$api_image" \
  MIGRATOR_IMAGE="$migrator_image" \
  WEB_IMAGE="$web_image" \
  "${compose[@]}" pull migrate api web

echo "Applying the migration and waiting for API and web health checks."
API_IMAGE="$api_image" \
  MIGRATOR_IMAGE="$migrator_image" \
  WEB_IMAGE="$web_image" \
  "${compose[@]}" up --detach --wait --no-build --force-recreate api web

echo "Deployment and local health checks completed for commit $commit."
