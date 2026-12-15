-- F1 · empleo.vacantes: estado 'vencida', columna encaje, vencimiento y top del día.
-- Sin DELETE. Antes de aplicar: supabase/checks/20261214_simulacion_vencer.sql (solo lectura).
-- Reversa: drop view empleo.top_del_dia; drop function empleo.vencer_vacantes(boolean),
--   empleo.encaje_de_notas(text); alter table empleo.vacantes drop column encaje;
--   y devolver las filas 'vencida' a su estado (lo dice la nota) antes de rehacer el CHECK.
begin;

-- El nombre del CHECK actual no se conoce: se quita cualquier CHECK que sea solo sobre `estado`.
do $$
declare c record;
begin
  for c in
    select k.conname from pg_constraint k
      join pg_attribute a on a.attrelid = k.conrelid and a.attname = 'estado'
     where k.conrelid = 'empleo.vacantes'::regclass and k.contype = 'c' and k.conkey = array[a.attnum]
  loop
    execute format('alter table empleo.vacantes drop constraint %I', c.conname);
  end loop;
  -- Otro CHECK que también mire `estado` podría rechazar 'vencida': abortar y revisarlo a mano.
  for c in
    select k.conname from pg_constraint k
      join pg_attribute a on a.attrelid = k.conrelid and a.attname = 'estado'
     where k.conrelid = 'empleo.vacantes'::regclass and k.contype = 'c' and a.attnum = any (k.conkey)
  loop
    raise exception 'CHECK compuesto sobre estado: % (revisar antes de migrar)', c.conname;
  end loop;
end $$;

alter table empleo.vacantes add constraint vacantes_estado_check check (estado in
  ('nueva','propuesta','postulada','descartada_por_mi','entrevista','rechazada','oferta','vencida'));

alter table empleo.vacantes add column if not exists encaje smallint;

create or replace function empleo.encaje_de_notas(p_notas text) returns smallint
language sql immutable set search_path = '' as $$
  select case when m.n <= 100 then m.n::smallint end
    from (select substring(p_notas from 'Encaje: ([0-9]{1,3})/100')::int as n) m
$$;

update empleo.vacantes set encaje = empleo.encaje_de_notas(notas)
 where encaje is null and empleo.encaje_de_notas(notas) is not null;

-- Devuelve siempre dos filas (propuesta y nueva). Solo p_simular = false escribe.
create or replace function empleo.vencer_vacantes(p_simular boolean default true)
returns table (estado_anterior text, cantidad bigint)
language plpgsql set search_path = '' as $$
begin
  if p_simular is distinct from false then
    return query
      select r.e, count(v.id)
        from (values ('propuesta', 7), ('nueva', 14)) r(e, dias)
        left join empleo.vacantes v on v.estado = r.e and v.creado_en < now() - make_interval(days => r.dias)
       group by r.e order by r.e;
    return;
  end if;

  return query
    with cambiadas as (
      update empleo.vacantes v
         set estado = 'vencida',
             actualizado_en = now(),
             notas = concat_ws(' | ', nullif(v.notas, ''), format('Vencida el %s: más de %s días como %s.',
                       (now() at time zone 'America/Bogota')::date, r.dias, r.e))
        from (values ('propuesta', 7), ('nueva', 14)) r(e, dias)
       where v.estado = r.e and v.creado_en < now() - make_interval(days => r.dias)
      returning r.e
    )
    select s.e, count(c.e) from (values ('propuesta'), ('nueva')) s(e)
      left join cambiadas c on c.e = s.e
     group by s.e order by s.e;
end $$;

-- `encaje` efectivo: si la rutina aún no llena la columna, se lee de notas.
create or replace view empleo.top_del_dia with (security_invoker = true) as
  select id, empresa, titulo, url, notas, cv_sugerido, creado_en,
         coalesce(encaje, empleo.encaje_de_notas(notas)) as encaje
    from empleo.vacantes
   where estado = 'propuesta'
   order by coalesce(encaje, empleo.encaje_de_notas(notas)) desc nulls last, creado_en desc, id desc
   limit 5;

revoke all on function empleo.vencer_vacantes(boolean) from public;
revoke all on function empleo.encaje_de_notas(text) from public;
revoke all on empleo.top_del_dia from public;

-- El dueño de la tabla (el usuario de la credencial de n8n) puede no ser quien aplica esto.
do $$
declare d name := (select pg_get_userbyid(relowner) from pg_class where oid = 'empleo.vacantes'::regclass);
begin
  execute format('grant execute on function empleo.vencer_vacantes(boolean), empleo.encaje_de_notas(text) to %I', d);
  execute format('grant select on empleo.top_del_dia to %I', d);
end $$;

commit;
