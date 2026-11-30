#!/usr/bin/env sh
set -eu

if [ "$#" -ne 2 ]; then
  echo 'Usage: staging-check.sh /absolute/path/staging.env https://staging.example.org' >&2
  exit 1
fi

environment_file=$1
origin=${2%/}
case "$origin" in https://*) ;; *) echo 'HTTPS origin required' >&2; exit 1;; esac
repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repository_root"

compose() {
  docker compose -f compose.yaml -f compose.staging.yaml --env-file "$environment_file" "$@"
}

request() {
  curl --silent --show-error --max-time 10 "$@"
}

request --fail --retry 8 --retry-all-errors --retry-delay 2 "$origin/healthz" >/dev/null
request --fail "$origin/api/v1/health" >/dev/null
request --fail "$origin/api/v1/archive/search?q=staging" >/dev/null
request --fail "$origin/media/health/live" >/dev/null

test "$(request -o /dev/null -w '%{http_code}' "$origin/internal/operations/v1/alerts")" = 404
test "$(request -o /dev/null -w '%{http_code}' "$origin/internal/media/v1/storage/profiles")" = 404
test "$(request -o /dev/null -w '%{http_code}' "$origin/api/admin/v1/dashboard")" = 401

compose exec -T api node --input-type=module - <<'JS'
import assert from 'node:assert/strict';

const options = (token, method = 'GET') => ({
  method,
  headers: { Authorization: 'Bearer ' + token },
  signal: AbortSignal.timeout(10_000),
});

const probe = await fetch(
  new URL('/internal/media/v1/storage/archive/probe', process.env.MEDIA_PROBE_ORIGIN),
  options(process.env.MEDIA_PROBE_TOKEN, 'POST'),
);
assert.equal(probe.status, 204, 'SFTP write/read/delete probe');

const alerts = await fetch(
  'http://127.0.0.1:3000/internal/operations/v1/alerts',
  options(process.env.OPERATIONS_BACKUP_REPORT_TOKEN),
);
assert.equal(alerts.status, 200, 'Private operations API');
const report = await alerts.json();
assert.ok(Array.isArray(report.alerts), 'Operational alert summary');
assert.ok(!report.alerts.some(({ code }) => code === 'media_worker_unavailable'), 'Worker heartbeat');
console.log(JSON.stringify({ activeAlerts: report.alerts.map(({ code }) => code) }));
JS
echo 'Staging ingress, readiness and private storage and operations checks passed.'
