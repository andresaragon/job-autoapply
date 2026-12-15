-- SOLO LECTURA. Se puede correr ANTES de aplicar la migración (no usa nada de ella).
-- Devuelve: cuántas filas vencería empleo.vencer_vacantes y el preflight del esquema real.
with v as (select * from empleo.vacantes)
select 'vencer' as seccion, r.estado as clave, count(v.id)::text as valor
  from (values ('propuesta', 7), ('nueva', 14)) r(estado, dias)
  left join v on v.estado = r.estado and v.creado_en < now() - make_interval(days => r.dias)
 group by r.estado
union all
select 'estado', estado, count(*)::text from v group by estado
union all
select 'columna', column_name, data_type || case when is_nullable = 'NO' then ' not null' else '' end
       || coalesce(' default ' || column_default, '')
  from information_schema.columns where table_schema = 'empleo' and table_name = 'vacantes'
union all
select 'restriccion', conname, pg_get_constraintdef(oid)
  from pg_constraint where conrelid = 'empleo.vacantes'::regclass
union all
select 'acceso', 'dueño de la tabla (debe ser el usuario de la credencial de n8n)', pg_get_userbyid(relowner)
       || case when relrowsecurity then ' · RLS activo' else ' · sin RLS' end
  from pg_class where oid = 'empleo.vacantes'::regclass
union all
select 'notas', 'con Encaje N/100', count(*)::text from v where notas ~ 'Encaje: [0-9]{1,3}/100'
union all
select 'notas', 'con Formulario:', count(*)::text from v where notas ~* 'Formulario:\s*https://'
union all
select 'notas', 'con Gap/Brecha:', count(*)::text from v where notas ~* '(gap|brecha)[^:|]{0,20}:'
union all
(select 'ejemplo_notas', id::text, left(notas, 400) from v where estado = 'propuesta' order by creado_en desc limit 2);
