-- =============================================================================
-- 0005 fulfilment picks up reserved inventory
--
-- `create_orders` (0004) now reserves stock rows up front, so fulfilment must
-- consume rows reserved for THIS order first and only then fall back to the
-- general available pool. Also makes `discounts.used` count exactly one
-- increment per redeemed code.
-- =============================================================================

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
  v_item public.inventory;
  v_inserted integer;
begin
  if p_event_id is not null then
    insert into public.payment_events (event_id, gateway, event_type, payload)
    values (p_event_id, 'tetrapay', 'payment.paid', jsonb_build_object('orderNumber', p_order_number))
    on conflict (event_id) do nothing;
    if not found then
      return jsonb_build_object('ok', true, 'duplicate', true);
    end if;
  end if;

  select * into v_intent from public.payment_intents where order_number = p_order_number;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'INTENT_NOT_FOUND');
  end if;
  if v_intent.status = 'paid' then
    return jsonb_build_object('ok', true, 'duplicate', true, 'checkoutGroup', v_intent.checkout_group);
  end if;
  if p_amount_toman < v_intent.amount_toman then
    return jsonb_build_object('ok', false, 'reason', 'AMOUNT_MISMATCH',
      'expected', v_intent.amount_toman, 'received', p_amount_toman);
  end if;

  update public.payment_intents
  set status = 'paid',
      token = coalesce(p_gateway_token, token),
      updated_at = now()
  where id = v_intent.id;

  update public.orders
  set status = 'paid',
      paid_at = now(),
      gateway_token = coalesce(p_gateway_token, gateway_token),
      gateway_ref_id = coalesce(p_gateway_ref_id, gateway_ref_id),
      updated_at = now()
  where checkout_group = v_intent.checkout_group and status = 'pending';
  get diagnostics v_updated = row_count;

  -- instant delivery: consume rows reserved for this order, else the open pool
  for v_order in
    select * from public.orders
    where checkout_group = v_intent.checkout_group and status = 'paid' and delivery = 'stock'
  loop
    select * into v_item
    from public.inventory
    where product_id = v_order.product_id
      and plan_id = v_order.plan_id
      and (
        (status = 'reserved' and assigned_order_id = v_order.id)
        or status = 'available'
      )
    order by (status = 'reserved') desc, created_at
    limit 1
    for update skip locked;

    if found then
      update public.inventory
      set status = 'delivered', assigned_order_id = v_order.id, updated_at = now()
      where id = v_item.id;

      update public.orders
      set status = 'delivered',
          delivery_credentials_text = v_item.credential_value,
          updated_at = now()
      where id = v_order.id;
      v_delivered := v_delivered + 1;
    end if;
  end loop;

  -- redeem the discount exactly once
  with redeemable as (
    select distinct on (o.discount_code) o.discount_code, o.id, o.user_id, o.discount_amount
    from public.orders o
    where o.checkout_group = v_intent.checkout_group
      and o.discount_code <> ''
      and o.discount_amount > 0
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

  -- let the buyer know (in-app notification)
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
