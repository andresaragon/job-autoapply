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
# 20261215: estado 'postular_solicitada'. Antes de aplicarla, el estado nuevo se rechaza; la simulación es de solo lectura.
if sql -c "update empleo.vacantes set estado = 'postular_solicitada' where empresa = 'p-baja'" >/dev/null 2>&1; then echo "el estado ya existía"; exit 1; fi
sim="$(sql < checks/20261215_simulacion_postular_solicitada.sql)"
echo "$sim" | grep -qx 'fuera_de_lista|filas|0' || { echo "simulación 20261215: filas fuera de lista"; exit 1; }
echo "$sim" | grep -qx 'check_compuesto|cantidad|0' || { echo "simulación 20261215: CHECK compuesto"; exit 1; }
echo "$sim" | grep -qx 'ya_aplicada|postular_solicitada en el CHECK actual|false' || { echo "simulación 20261215: ya aplicada"; exit 1; }
sql < migrations/20261215_postular_solicitada.sql
sql < migrations/20261215_postular_solicitada.sql   # repetible
sql < tests/postular_solicitada.test.sql
# Un CHECK compuesto sobre `estado` (DDL real sin verificar) debe abortar la migración entera.
docker exec "$c" psql -h 127.0.0.1 -U postgres -qc 'create database compuesto' >/dev/null
sed '/^create role/d' tests/fixture.sql | sql -d compuesto
sql -d compuesto -c "alter table empleo.vacantes add constraint otro check (estado <> 'x' or url is not null)"
if sql -d compuesto < migrations/20261214_empleo_digest.sql >/dev/null 2>&1; then echo "debió abortar"; exit 1; fi
[ "$(sql -d compuesto -c "select count(*) from information_schema.columns where table_schema='empleo' and column_name='encaje'")" = 0 ] || { echo "quedó a medias"; exit 1; }
# El dueño de la tabla (el usuario de n8n) no es quien aplica la migración: debe poder usar todo.
docker exec "$c" psql -h 127.0.0.1 -U postgres -qc 'create database duenos' >/dev/null
sed '/^create role/d' tests/fixture.sql | sql -d duenos
sql -d duenos -c "create role duenio nologin; grant usage on schema empleo to duenio; alter table empleo.vacantes owner to duenio"
sql -d duenos < migrations/20261214_empleo_digest.sql >/dev/null 2>&1
sql -d duenos -c "set role duenio; select * from empleo.vencer_vacantes(false); select * from empleo.top_del_dia" >/dev/null || { echo "el dueño de la tabla no puede usar la función o la vista"; exit 1; }
# 20261215 también aborta ante un CHECK compuesto y deja el CHECK anterior en su sitio.
docker exec "$c" psql -h 127.0.0.1 -U postgres -qc 'create database compuesto2' >/dev/null
sed '/^create role/d' tests/fixture.sql | sql -d compuesto2
sql -d compuesto2 -c "alter table empleo.vacantes add constraint otro check (estado <> 'x' or url is not null)"
if sql -d compuesto2 < migrations/20261215_postular_solicitada.sql >/dev/null 2>&1; then echo "20261215 debió abortar"; exit 1; fi
[ "$(sql -d compuesto2 -c "select count(*) from pg_constraint where conrelid='empleo.vacantes'::regclass and conname='vacantes_estado_check'")" = 1 ] || { echo "20261215 dejó la tabla sin su CHECK"; exit 1; }
echo OK
