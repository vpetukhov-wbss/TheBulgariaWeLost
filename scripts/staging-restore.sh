#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 || ( $1 != snapshot && $1 != prepare && $1 != cleanup ) ]]; then
  echo 'Usage: staging-restore.sh snapshot|prepare|cleanup /absolute/path/staging.env /absolute/path/restore-directory' >&2
  exit 1
fi

action=$1
environment_file=$2
restore_directory=$3
repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repository_root"

if [[ $environment_file != /* || $restore_directory != /* || ! -f $environment_file || ! -d $restore_directory ]]; then
  echo 'Use absolute paths to the staging env file and disposable restore directory.' >&2
  exit 1
fi

umask 077
project_file="$restore_directory/project"
override="$restore_directory/compose.yaml"

staging() {
  docker compose -f compose.yaml -f compose.staging.yaml --env-file "$environment_file" "$@"
}

restored() {
  staging -f "$override" --project-name "$project" "$@"
}

if [[ $action == cleanup ]]; then
  [[ -f $project_file && -f $override ]] || exit 0
  read -r project < "$project_file"
  [[ $project =~ ^twl-restore-[a-f0-9]{16}$ ]] || exit 1
  restored down --volumes
  exit 0
fi

snapshot() {
  if [[ -n $(find "$restore_directory" -mindepth 1 -maxdepth 1 -print -quit) ]]; then
    echo 'The snapshot directory must be empty.' >&2
    exit 1
  fi

  project="twl-restore-$(od -An -N 8 -tx1 /dev/urandom | tr -d ' \n')"
  printf '%s\n' "$project" > "$project_file"
  cat > "$override" <<'YAML'
services:
  edge:
    ports: !override ["127.0.0.1:8443:443"]
YAML

  # Capture MongoDB and SFTP together with business writes paused.
  local database=bulgaria_archive_staging
  date +%s > "$restore_directory/snapshot-start"
  staging exec -T mongo mongodump --quiet --db "$database" --archive --gzip > "$restore_directory/mongo.gz"
  staging exec -T -u 0 sftp tar -C /home/media/archive -cpf - . > "$restore_directory/sftp.tar"
  test -s "$restore_directory/mongo.gz"
  test -s "$restore_directory/sftp.tar"
  sha256sum "$restore_directory/mongo.gz" "$restore_directory/sftp.tar" > "$restore_directory/SHA256SUMS"
}

if [[ $action == snapshot ]]; then
  snapshot
  exit 0
fi
if [[ -z $(find "$restore_directory" -mindepth 1 -maxdepth 1 -print -quit) ]]; then
  snapshot
fi

read -r project < "$project_file"
[[ $project =~ ^twl-restore-[a-f0-9]{16}$ && -f $override ]] || exit 1
sha256sum --check --status "$restore_directory/SHA256SUMS"
if [[ -n $(restored ps -aq) ]]; then
  echo 'The restore project already contains containers. Clean up the isolated stack before retrying.' >&2
  exit 1
fi

date +%s > "$restore_directory/restore-start"
restored up -d --wait --wait-timeout 180 mongo sftp opensearch
restored exec -T mongo mongorestore --quiet --stopOnError --archive --gzip < "$restore_directory/mongo.gz"
restored exec -T -u 0 sftp tar -C /home/media/archive -xpf - < "$restore_directory/sftp.tar"
# Export after loading the snapshot so this also includes deletions made after the backup.
journal="$restore_directory/account-deletions.json"
staging exec -T api npm run --silent account-deletion-journal -- export > "$journal"
restored run --no-deps --rm -T api sh -c 'npm run migrate >&2 && npm run --silent account-deletion-journal -- replay' < "$journal"
restored up -d --no-build --wait --wait-timeout 180 api media web edge
