-- =============================================================================
-- 0010 security and payment correctness fixes
-- =============================================================================

-- Bootstrap the first administrator atomically. The lock serializes competing
-- claims, and auth.uid() binds the new role to the authenticated caller.
create or replace function app.claim_first_admin()
returns boolean
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;

  perform pg_advisory_xact_lock(hashtext('echshop:first-admin'));
  if exists (select 1 from public.admin_roles) then
    return false;
  end if;

  insert into public.admin_roles (user_id, note)
  values (v_uid, 'اولین مدیر فروشگاه');
  return true;
end;
$$;
revoke all on function app.claim_first_admin() from public, anon, authenticated;

-- Keep sensitive profile values out of all direct client updates. Admin plan
-- changes are exposed through a narrowly scoped, role-checked RPC instead.
revoke update on public.profiles from anon, authenticated;
grant update (display_name, favorites) on public.profiles to authenticated;

create or replace function public.admin_update_user_plan(p_user_id uuid, p_plan text)
returns boolean
language plpgsql
security definer
set search_path = public, app
as $$
begin
  if not app.is_admin() then
    raise exception 'ADMIN_REQUIRED' using errcode = '42501';
  end if;
  if p_user_id is null or char_length(coalesce(trim(p_plan), '')) > 40 then
    raise exception 'INVALID_PLAN' using errcode = '22023';
  end if;
  update public.profiles
  set plan = coalesce(nullif(trim(p_plan), ''), 'عادی'), updated_at = now()
  where id = p_user_id;
  return found;
end;
$$;
revoke all on function public.admin_update_user_plan(uuid, text) from public, anon;
grant execute on function public.admin_update_user_plan(uuid, text) to authenticated;

-- Replace payment fulfillment with exact amount checks, row locking and event
-- idempotency that only records a valid event. Any failure rolls the whole RPC
-- transaction back, allowing the gateway to retry safely.
create or replace function app.mark_payment_paid(
  p_order_number text,
  p_amount_toman bigint,
  p_gateway_token text default null,
  p_gateway_ref_id text default null,
  p_event_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_intent public.payment_intents;
  v_order public.orders;
  v_updated integer;
  v_delivered integer := 0;
  v_credentials text;
  v_delivery_count integer;
  v_inserted integer;
begin
  if p_amount_toman is null or p_amount_toman < 0 then
    return jsonb_build_object('ok', false, 'reason', 'INVALID_AMOUNT');
  end if;

  select * into v_intent
  from public.payment_intents
  where order_number = p_order_number
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'INTENT_NOT_FOUND');
  end if;
  if v_intent.status = 'paid' then
    return jsonb_build_object('ok', true, 'duplicate', true, 'checkoutGroup', v_intent.checkout_group);
  end if;
  if p_amount_toman <> v_intent.amount_toman then
    return jsonb_build_object('ok', false, 'reason', 'AMOUNT_MISMATCH',
      'expected', v_intent.amount_toman, 'received', p_amount_toman);
  end if;
  if v_intent.token is not null and p_gateway_token is distinct from v_intent.token then
    return jsonb_build_object('ok', false, 'reason', 'TOKEN_MISMATCH');
  end if;

  if p_event_id is not null then
    insert into public.payment_events (event_id, gateway, event_type, payload)
    values (p_event_id, 'tetrapay', 'payment.paid', jsonb_build_object('orderNumber', p_order_number))
    on conflict (event_id) do nothing;
    if not found then
      return jsonb_build_object('ok', true, 'duplicate', true, 'checkoutGroup', v_intent.checkout_group);
    end if;
  end if;

  update public.payment_intents
  set status = 'paid', token = coalesce(p_gateway_token, token), updated_at = now()
  where id = v_intent.id;

  update public.orders
  set status = 'paid', paid_at = now(),
      gateway_token = coalesce(p_gateway_token, gateway_token),
      gateway_ref_id = coalesce(p_gateway_ref_id, gateway_ref_id), updated_at = now()
  where checkout_group = v_intent.checkout_group and status = 'pending';
  get diagnostics v_updated = row_count;

  for v_order in
    select * from public.orders
    where checkout_group = v_intent.checkout_group and status = 'paid' and delivery = 'stock'
    for update
  loop
    with picked as (
      select id from public.inventory
      where product_id = v_order.product_id
        and plan_id = v_order.plan_id
        and ((status = 'reserved' and assigned_order_id = v_order.id) or status = 'available')
      order by (status = 'reserved') desc, created_at
      limit v_order.quantity
      for update skip locked
    ), delivered as (
      update public.inventory i
      set status = 'delivered', assigned_order_id = v_order.id, updated_at = now()
      from picked
      where i.id = picked.id
      returning i.credential_value
    )
    select count(*)::integer, string_agg(credential_value, E'\n' order by credential_value)
    into v_delivery_count, v_credentials
    from delivered;

    if v_delivery_count <> v_order.quantity then
      raise exception 'FULFILLMENT_STOCK_MISMATCH:%', v_order.order_number using errcode = 'P0001';
    end if;

    update public.orders
    set status = 'delivered', delivery_credentials_text = coalesce(v_credentials, ''), updated_at = now()
    where id = v_order.id;
    v_delivered := v_delivered + v_delivery_count;
  end loop;

  with redeemable as (
    select distinct on (o.discount_code) o.discount_code, o.id, o.user_id, o.discount_amount
    from public.orders o
    where o.checkout_group = v_intent.checkout_group
      and o.discount_code <> '' and o.discount_amount > 0
    order by o.discount_code, o.created_at
  ), inserted as (
    insert into public.discount_redemptions (code, order_id, user_id, amount)
    select discount_code, id, user_id, discount_amount from redeemable
    on conflict (order_id) do nothing
    returning code
  )
  update public.discounts d
  set used = d.used + 1
  where d.code in (select code from inserted);
  get diagnostics v_inserted = row_count;

  insert into public.notifications (user_id, title, body)
  select distinct o.user_id, 'پرداخت سفارش تایید شد',
         'سفارش شما با موفقیت پرداخت شد و در حال آماده‌سازی است.'
  from public.orders o
  where o.checkout_group = v_intent.checkout_group;

  return jsonb_build_object(
    'ok', true, 'checkoutGroup', v_intent.checkout_group,
    'ordersUpdated', v_updated, 'delivered', v_delivered, 'discountsUsed', v_inserted
  );
end;
$$;
revoke all on function app.mark_payment_paid(text, bigint, text, text, text)
  from public, anon, authenticated;
