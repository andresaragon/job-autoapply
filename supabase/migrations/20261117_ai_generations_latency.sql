-- Migración aditiva y segura para telemetría de latencia
alter table public.ai_generations 
  add column if not exists latencia_ms integer;

comment on column public.ai_generations.latencia_ms is 'Latencia de inferencia en milisegundos';
