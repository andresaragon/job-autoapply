-- Estado 'postular_solicitada' en empleo.vacantes: el botón «Postular» del digest de Telegram lo pone,
-- y un script del anfitrión (remote-apply/host/poller.py) lo recoge para abrir el navegador remoto.
-- Solo cambia la restricción vacantes_estado_check: no toca ninguna fila.
-- Requiere la migración 20261214_empleo_digest.sql (ya incluye 'vencida'). Antes de aplicar:
--   supabase/checks/20261215_simulacion_postular_solicitada.sql (solo lectura).
-- Reversa: devolver a 'propuesta' las filas 'postular_solicitada' y rehacer el CHECK sin ese estado:
--   update empleo.vacantes set estado = 'propuesta' where estado = 'postular_solicitada';
--   alter table empleo.vacantes drop constraint vacantes_estado_check;
--   alter table empleo.vacantes add constraint vacantes_estado_check check (estado in
--     ('nueva','propuesta','postulada','descartada_por_mi','entrevista','rechazada','oferta','vencida'));
begin;

-- Mismo criterio que 20261214: se quita el CHECK que sea solo sobre `estado`; si otro CHECK también
-- mira `estado`, se aborta para revisarlo a mano (todo queda en la misma transacción).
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
  for c in
    select k.conname from pg_constraint k
      join pg_attribute a on a.attrelid = k.conrelid and a.attname = 'estado'
     where k.conrelid = 'empleo.vacantes'::regclass and k.contype = 'c' and a.attnum = any (k.conkey)
  loop
    raise exception 'CHECK compuesto sobre estado: % (revisar antes de migrar)', c.conname;
  end loop;
end $$;

-- Si hay filas con un estado fuera de la lista (p. ej. 'vencida' sin haber aplicado 20261214), el ADD falla
-- y la transacción revierte, incluida la eliminación del CHECK anterior.
alter table empleo.vacantes add constraint vacantes_estado_check check (estado in
  ('nueva','propuesta','postular_solicitada','postulada','descartada_por_mi','entrevista','rechazada','oferta','vencida'));

commit;
