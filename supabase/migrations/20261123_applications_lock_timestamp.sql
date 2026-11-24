-- Migración: Añadir timestamp de bloqueo (locked_at) para recuperación segura de locks huérfanos
-- Permite expiración de leases en GET /api/worker/next sin colisionar con created_at.

alter table public.applications
  add column if not exists locked_at timestamptz;

create index if not exists idx_applications_estado_locked_at
  on public.applications(estado, locked_at)
  where estado = 'en_proceso';
