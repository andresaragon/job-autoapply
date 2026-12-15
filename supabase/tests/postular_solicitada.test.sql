\set ON_ERROR_STOP on
-- Se corre DESPUÉS de 20261214 y 20261215. Comprueba el CHECK nuevo sin tocar el resto.
create temp table antes as select * from empleo.vacantes;

do $$ begin
  assert (select count(*) from empleo.vacantes) = (select count(*) from antes), 'no borra ni agrega';
  assert not exists ((table empleo.vacantes) except (table antes)), 'la migración no cambia ninguna fila';
  assert (select count(*) from pg_constraint where conrelid = 'empleo.vacantes'::regclass and conname = 'vacantes_estado_check') = 1,
         'una sola restricción vacantes_estado_check';
end $$;

-- El estado nuevo se acepta desde propuesta, nueva y vencida, y se puede pasar a postulada o volver a propuesta.
do $$ begin
  update empleo.vacantes set estado = 'postular_solicitada' where empresa in ('p-alta', 'n-reciente', 'p-vieja');
  assert (select count(*) from empleo.vacantes where estado = 'postular_solicitada') = 3, 'acepta el estado nuevo';
  update empleo.vacantes set estado = 'postulada' where empresa = 'p-alta';
  update empleo.vacantes set estado = 'propuesta' where empresa = 'n-reciente';
  assert (select estado from empleo.vacantes where empresa = 'p-alta') = 'postulada', 'pasa a postulada';
  assert (select estado from empleo.vacantes where empresa = 'n-reciente') = 'propuesta', 'puede volver a propuesta';
end $$;

-- Una vacante solicitada no se vence ni sale en el top del día (solo lo hacen propuesta y nueva).
do $$ begin
  assert exists (select 1 from empleo.vacantes where empresa = 'p-vieja' and estado = 'postular_solicitada');
  perform * from empleo.vencer_vacantes(false);
  assert (select estado from empleo.vacantes where empresa = 'p-vieja') = 'postular_solicitada', 'no vence solicitadas';
  assert not exists (select 1 from empleo.top_del_dia where empresa = 'p-vieja'), 'no sale en el digest';
end $$;

-- Sigue rechazando lo que no es un estado válido.
do $$ begin
  begin
    update empleo.vacantes set estado = 'cualquiera' where empresa = 'p-baja';
    raise exception 'debió rechazar';
  exception when check_violation then null;
  end;
end $$;
