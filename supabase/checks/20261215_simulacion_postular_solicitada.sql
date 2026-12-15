-- SOLO LECTURA. Se corre ANTES de aplicar 20261215_postular_solicitada.sql (no usa nada de ella).
-- Responde: ¿qué restricciones hay sobre `estado`, qué estados existen y cabría cada fila en la lista nueva?
with nuevo(estado) as (values ('nueva'),('propuesta'),('postular_solicitada'),('postulada'),
  ('descartada_por_mi'),('entrevista'),('rechazada'),('oferta'),('vencida'))
select 'restriccion' as seccion, conname as clave, pg_get_constraintdef(oid) as valor
  from pg_constraint where conrelid = 'empleo.vacantes'::regclass and contype = 'c'
union all
select 'estado', estado, count(*)::text from empleo.vacantes group by estado
union all
-- Debe dar 0: filas cuyo estado no cabe en la lista nueva (harían fallar la migración).
select 'fuera_de_lista', 'filas', count(*)::text from empleo.vacantes v
  where not exists (select 1 from nuevo n where n.estado = v.estado)
union all
-- Debe dar 0: CHECK que mira `estado` junto con otra columna (la migración aborta si existe).
select 'check_compuesto', 'cantidad', count(*)::text
  from pg_constraint k join pg_attribute a on a.attrelid = k.conrelid and a.attname = 'estado'
 where k.conrelid = 'empleo.vacantes'::regclass and k.contype = 'c' and a.attnum = any (k.conkey)
   and k.conkey <> array[a.attnum]
union all
select 'ya_aplicada', 'postular_solicitada en el CHECK actual',
       (exists (select 1 from pg_constraint where conrelid = 'empleo.vacantes'::regclass and contype = 'c'
                  and pg_get_constraintdef(oid) like '%postular_solicitada%'))::text;
