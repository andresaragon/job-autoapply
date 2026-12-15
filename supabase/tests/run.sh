#!/usr/bin/env bash
# Prueba la migración en un Postgres desechable (Docker). No toca Supabase.
set -euo pipefail
cd "$(dirname "$0")/.."
c="empleo-test-$$"
trap 'docker rm -f "$c" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$c" -e POSTGRES_PASSWORD=x postgres:17-alpine >/dev/null
for _ in $(seq 60); do docker exec "$c" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
sql() { docker exec -i "$c" psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
sql < tests/fixture.sql
# La simulación previa (sin migración) debe dar lo mismo que la función.
previa="$(sql < checks/20261214_simulacion_vencer.sql | grep '^vencer|' | sort)"
[ "$previa" = $'vencer|nueva|1\nvencer|propuesta|1' ] || { echo "simulación previa distinta: $previa"; exit 1; }
sql < migrations/20261214_empleo_digest.sql
sql < migrations/20261214_empleo_digest.sql   # repetible
sql < tests/empleo_digest.test.sql
echo OK
