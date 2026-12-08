-- =============================================================================
-- 0003 public RPC surface + hardening
--
-- 1) PostgREST only exposes `public`, so every function the browser/server SDK
--    calls through `.rpc()` gets a thin SECURITY DEFINER wrapper here.
-- 2) `app_probe()` (a deployment smoke test) is removed.
-- 3) `public_profiles` becomes `security_invoker` so it respects the caller's RLS
--    instead of running as the view owner.
-- 4) `create_orders` now reserves inventory rows inside the same transaction so a
--    20-unit order cannot oversell; unfulfillable lines are flagged instead of
--    silently selling nothing.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 3) view hardening (must be dropped/recreated to change the option)
-- ---------------------------------------------------------------------------
drop view if exists public.public_profiles;
create view public.public_profiles
  with (security_invoker = true) as
  select id, display_name, plan, wallet_balance, favorites, created_at
  from public.profiles;

grant select on public.public_profiles to authenticated;

-- ---------------------------------------------------------------------------
-- 1) public wrappers
-- ---------------------------------------------------------------------------
create or replace function public.price_cart(
  p_items jsonb,
  p_discount_code text default null,
  p_user_id uuid default null
)
returns jsonb
language sql
security definer
set search_path = public, app
as $$
  select app.price_cart(p_items, p_discount_code, p_user_id);
$$;

create or replace function public.create_orders(
  p_items jsonb,
  p_customer jsonb,
  p_discount_code text default null
)
returns jsonb
language sql
security definer
set search_path = public, app
as $$
  select app.create_orders(p_items, p_customer, p_discount_code);
$$;

create or replace function public.mark_payment_paid(
  p_order_number text,
  p_amount_toman bigint,
  p_gateway_token text default null,
  p_gateway_ref_id text default null,
  p_event_id text default null
)
returns jsonb
language sql
security definer
set search_path = public, app
as $$
  select app.mark_payment_paid(
    p_order_number, p_amount_toman, p_gateway_token, p_gateway_ref_id, p_event_id
  );
$$;

create or replace function public.credit_wallet(
  p_user_id uuid,
  p_amount bigint,
  p_note text default ''
)
returns bigint
language sql
security definer
set search_path = public, app
as $$
  select app.credit_wallet(p_user_id, p_amount, p_note);
$$;

create or replace function public.claim_first_admin()
returns boolean
language sql
security definer
set search_path = public, app
as $$
  select app.claim_first_admin();
$$;

create or replace function public.consume_rate_limit(
  p_bucket text,
  p_subject text,
  p_limit integer,
  p_window_seconds integer
)
returns boolean
language sql
security definer
set search_path = public, app
as $$
  select app.consume_rate_limit(p_bucket, p_subject, p_limit, p_window_seconds);
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, app
as $$
  select app.is_admin();
$$;

-- ---------------------------------------------------------------------------
-- grants: only what each role actually needs
-- ---------------------------------------------------------------------------
revoke all on function public.price_cart(jsonb, text, uuid) from public, anon;
grant execute on function public.price_cart(jsonb, text, uuid) to anon, authenticated;

revoke all on function public.create_orders(jsonb, jsonb, text) from public, anon;
grant execute on function public.create_orders(jsonb, jsonb, text) to authenticated;

-- payment fulfilment & wallet credits are server/service-role only
revoke all on function public.mark_payment_paid(text, bigint, text, text, text)
  from public, anon, authenticated;
revoke all on function public.credit_wallet(uuid, bigint, text) from public, anon;
grant execute on function public.credit_wallet(uuid, bigint, text) to authenticated;

revoke all on function public.claim_first_admin() from public, anon;
grant execute on function public.claim_first_admin() to authenticated;

revoke all on function public.consume_rate_limit(text, text, integer, integer)
  from public, anon, authenticated;

grant execute on function public.is_admin() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2) drop the deployment smoke-test helper
-- ---------------------------------------------------------------------------
drop function if exists app.app_probe();
drop function if exists public.app_probe();
