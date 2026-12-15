-- Esquema sintético: imita empleo.vacantes (columnas tomadas de la Edge Function empleo-autofill).
-- El DDL real NO se ha verificado; supabase/checks/ trae el preflight para compararlo.
create role anon; create role authenticated;
create schema empleo;
create table empleo.vacantes (
  id bigint generated always as identity primary key,
  fuente text, empresa text, titulo text, url text, fuente_job_id text,
  notas text, carta text, respuestas_sugeridas text, cv_sugerido text,
  relacion text, salario text, elegibilidad text,
  estado text not null default 'nueva'
    check (estado in ('nueva','propuesta','postulada','descartada_por_mi','entrevista','rechazada','oferta')),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  fecha_postulacion date, fecha_seguimiento date
);
alter table empleo.vacantes enable row level security;

insert into empleo.vacantes (empresa, estado, creado_en, notas) values
  ('p-vieja',   'propuesta', now() - interval '8 days',  'Encaje: 82/100 · algo'),
  ('p-reciente','propuesta', now() - interval '6 days',  'Encaje: 70/100'),
  ('p-nula',    'propuesta', now() - interval '1 day',   'sin puntaje'),
  ('p-alta',    'propuesta', now() - interval '2 days',  'Encaje: 95/100'),
  ('p-emp-new', 'propuesta', now() - interval '1 hour',  'Encaje: 60/100'),
  ('p-emp-old', 'propuesta', now() - interval '3 days',  'Encaje: 60/100'),
  ('p-baja',    'propuesta', now() - interval '1 day',   'Encaje: 10/100'),
  ('p-rota',    'propuesta', now() - interval '1 day',   'Encaje: 150/100'),
  ('n-vieja',   'nueva',     now() - interval '15 days', null),
  ('n-reciente','nueva',     now() - interval '13 days', 'Encaje: 1000/100'),
  ('x-post',    'postulada',         now() - interval '100 days', 'Encaje: 50/100'),
  ('x-entr',    'entrevista',        now() - interval '100 days', null),
  ('x-ofer',    'oferta',            now() - interval '100 days', null),
  ('x-rech',    'rechazada',         now() - interval '100 days', null),
  ('x-desc',    'descartada_por_mi', now() - interval '100 days', null);
