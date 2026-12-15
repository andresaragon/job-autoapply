\set ON_ERROR_STOP on
create temp table antes as select * from empleo.vacantes;

do $$ begin
  assert (select encaje from empleo.vacantes where empresa='p-vieja') = 82, 'backfill';
  assert (select encaje from empleo.vacantes where empresa='p-nula') is null, 'sin coincidencia = null';
  assert (select encaje from empleo.vacantes where empresa='p-rota') is null, 'mayor que 100 = null';
  assert (select encaje from empleo.vacantes where empresa='n-reciente') is null, '4 digitos = null';
  assert (select encaje from empleo.vacantes where empresa='x-post') = 50, 'backfill en cualquier estado';
  assert not has_function_privilege('anon','empleo.vencer_vacantes(boolean)','execute'), 'anon no ejecuta';
end $$;

do $$ begin
  assert (select jsonb_object_agg(estado_anterior, cantidad) from empleo.vencer_vacantes()) = '{"nueva":1,"propuesta":1}', 'conteo simulado';
  assert (select jsonb_object_agg(estado_anterior, cantidad) from empleo.vencer_vacantes(null)) = '{"nueva":1,"propuesta":1}', 'null simula';
  assert not exists (select 1 from empleo.vacantes where estado='vencida'), 'simular no cambia';
  assert not exists ((table empleo.vacantes) except (table antes)), 'simular no toca filas';
end $$;

do $$ begin
  assert (select jsonb_object_agg(estado_anterior, cantidad) from empleo.vencer_vacantes(false)) = '{"nueva":1,"propuesta":1}', 'conteo real';
  assert (select array_agg(empresa order by empresa) from empleo.vacantes where estado='vencida') = array['n-vieja','p-vieja'], 'solo las viejas';
  assert (select notas from empleo.vacantes where empresa='p-vieja') ~ '^Encaje: 82/100 · algo \| Vencida el \d{4}-\d\d-\d\d: más de 7 días como propuesta\.$', 'nota propuesta';
  assert (select notas from empleo.vacantes where empresa='n-vieja') ~ '^Vencida el \d{4}-\d\d-\d\d: más de 14 días como nueva\.$', 'nota nueva';
  assert not exists ((select * from antes where empresa like 'x-%') except (table empleo.vacantes)), 'estados protegidos intactos';
  assert (select count(*) from empleo.vacantes) = (select count(*) from antes), 'no borra';
  assert (select jsonb_object_agg(estado_anterior, cantidad) from empleo.vencer_vacantes(false)) = '{"nueva":0,"propuesta":0}', 'idempotente, siempre dos filas';
end $$;

do $$ begin
  assert (select array_agg(empresa order by n) from (select empresa, row_number() over () n from empleo.top_del_dia) t)
         = array['p-alta','p-reciente','p-emp-new','p-emp-old','p-baja'], 'orden y limite';
end $$;

-- Fila nueva escrita por la rutina antes de que ajuste `encaje`: la vista lo lee de notas.
insert into empleo.vacantes (empresa, estado, notas) values ('p-sin-col','propuesta','Encaje: 99/100');
do $$ begin
  assert (select empresa from empleo.top_del_dia limit 1) = 'p-sin-col', 'encaje efectivo desde notas';
  assert (select encaje from empleo.top_del_dia limit 1) = 99, 'encaje efectivo expuesto';
end $$;
