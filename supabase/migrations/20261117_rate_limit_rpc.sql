-- Tabla para control de tasa distribuido
create table if not exists public.rate_limits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  timestamp timestamp with time zone not null default now()
);

create index if not exists idx_rate_limits_user_action_ts 
  on public.rate_limits(user_id, action, timestamp desc);

-- RPC atómica para verificar y registrar límite de tasa
create or replace function public.check_rate_limit(
  p_user_id uuid,
  p_action text,
  p_max_requests integer default 20,
  p_window_seconds integer default 60
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_cutoff timestamp with time zone;
begin
  v_cutoff := now() - (p_window_seconds || ' seconds')::interval;
  
  -- Limpieza oportunista de registros viejos para mantener la tabla liviana
  delete from public.rate_limits
   where user_id = p_user_id
     and action = p_action
     and timestamp < v_cutoff;

  -- Contar peticiones en la ventana activa
  select count(*)
    into v_count
    from public.rate_limits
   where user_id = p_user_id
     and action = p_action
     and timestamp >= v_cutoff;

  if v_count >= p_max_requests then
    return false; -- Rate limit excedido
  end if;

  -- Registrar esta petición
  insert into public.rate_limits(user_id, action, timestamp)
  values (p_user_id, p_action, now());

  return true; -- Permitido
end;
$$;

revoke all on function public.check_rate_limit(uuid, text, integer, integer) from public, anon;
grant execute on function public.check_rate_limit(uuid, text, integer, integer) to authenticated, service_role;
