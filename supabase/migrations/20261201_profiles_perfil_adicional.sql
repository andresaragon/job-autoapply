-- Texto libre del candidato para el relleno con IA del worker (resumen profesional,
-- autorización de trabajo, idiomas). Sustituye al perfil fijo que tenía el código.
-- Aditiva y nullable: no cambia RLS (las políticas de profiles ya filtran por auth.uid()).
alter table public.profiles
  add column if not exists perfil_adicional text;

alter table public.profiles
  drop constraint if exists profiles_perfil_adicional_largo;
alter table public.profiles
  add constraint profiles_perfil_adicional_largo
  check (perfil_adicional is null or char_length(perfil_adicional) <= 4000);
