-- =============================================================================
-- 0004 inventory reservation during checkout
--
-- Before: `create_orders` sold "stock" lines without touching `inventory`, so two
-- concurrent buyers could pay for the last key and one would get nothing.
-- Now: the loop reserves `quantity` available rows per stock line with
-- `FOR UPDATE SKIP LOCKED`, and refuses the order if the pool cannot cover it.
-- Reservation is released automatically for unpaid orders by `app.mark_payment_paid`
-- turning them into delivered rows, or by `release_stale_reservations()`.
-- =============================================================================

create or replace function app.create_orders(
  p_items jsonb,
  p_customer jsonb,
  p_discount_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_priced jsonb;
  v_line jsonb;
  v_group uuid := gen_random_uuid();
  v_order_ids uuid[] := '{}';
  v_order_id uuid;
  v_number text;
  v_discount_amount bigint;
  v_discount_code text;
  v_total bigint;
  v_attempt integer := 0;
  v_offset integer := 0;
  v_qty integer;
  v_reserved integer;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;
  if coalesce(trim(p_customer ->> 'name'), '') = '' then
    raise exception 'NAME_REQUIRED' using errcode = '22023';
  end if;
  if coalesce(trim(p_customer ->> 'email'), '') !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
    raise exception 'EMAIL_INVALID' using errcode = '22023';
  end if;

  v_priced := app.price_cart(p_items, p_discount_code, v_uid);
  v_discount_amount := (v_priced ->> 'discountAmount')::bigint;
  v_discount_code := coalesce(v_priced ->> 'discountCode', '');
  v_total := (v_priced ->> 'total')::bigint;

  if v_total < 1000 then
    raise exception 'AMOUNT_TOO_LOW' using errcode = '22023';
  end if;

  for v_line in select * from jsonb_array_elements(v_priced -> 'lines') loop
    v_order_id := gen_random_uuid();
    loop
      v_attempt := v_attempt + 1;
      v_number := 'ECH-' || to_char(now() at time zone 'utc', 'YYMMDD') || '-' ||
                  lpad(((floor(random() * 100000))::integer + v_offset)::text, 5, '0');
      exit when not exists (select 1 from public.orders where order_number = v_number);
      v_offset := v_offset + 1;
      if v_attempt > 50 then
        raise exception 'ORDER_NUMBER_COLLISION' using errcode = '23505';
      end if;
    end loop;

    insert into public.orders (
      id, order_number, user_id, customer_name, customer_email, customer_phone,
      product_id, product_title, plan_id, plan_title, delivery, quantity,
      unit_price, subtotal, discount_amount, discount_code, amount,
      payment_method, status, gateway, checkout_group
    ) values (
      v_order_id, v_number, v_uid,
      trim(p_customer ->> 'name'), lower(trim(p_customer ->> 'email')),
      coalesce(trim(p_customer ->> 'phone'), ''),
      v_line ->> 'productId', v_line ->> 'productTitle',
      v_line ->> 'planId', v_line ->> 'planTitle',
      v_line ->> 'delivery', (v_line ->> 'quantity')::integer,
      (v_line ->> 'unitPrice')::bigint,
      (v_line ->> 'lineTotal')::bigint,
      0, v_discount_code, (v_line ->> 'lineTotal')::bigint,
      'gateway', 'pending', 'tetrapay', v_group
    );

    -- reserve stock atomically for instant-delivery lines
    if (v_line ->> 'delivery') = 'stock' then
      v_qty := (v_line ->> 'quantity')::integer;

      with picked as (
        select id from public.inventory
        where product_id = v_line ->> 'productId'
          and plan_id = v_line ->> 'planId'
          and status = 'available'
        order by created_at
        limit v_qty
        for update skip locked
      )
      update public.inventory i
      set status = 'reserved', assigned_order_id = v_order_id, updated_at = now()
      from picked
      where i.id = picked.id;
      get diagnostics v_reserved = row_count;

      if v_reserved < v_qty then
        raise exception 'OUT_OF_STOCK:%', v_line ->> 'productTitle' using errcode = 'P0001';
      end if;
    end if;

    v_order_ids := v_order_ids || v_order_id;
  end loop;

  -- put the whole cart discount on the first order (single payable intent)
  if v_discount_amount > 0 then
    update public.orders
    set discount_amount = v_discount_amount,
        amount = greatest(0, subtotal - v_discount_amount)
    where id = v_order_ids[1];
  end if;

  return jsonb_build_object(
    'checkoutGroup', v_group,
    'orderIds', to_jsonb(v_order_ids),
    'primaryOrderId', v_order_ids[1],
    'orderNumbers', (
      select coalesce(jsonb_agg(order_number order by created_at), '[]'::jsonb)
      from public.orders where checkout_group = v_group
    ),
    'subtotal', (v_priced ->> 'subtotal')::bigint,
    'discountAmount', v_discount_amount,
    'discountCode', v_discount_code,
    'total', v_total
  );
end;
$$;

revoke all on function app.create_orders(jsonb, jsonb, text) from public, anon;
grant execute on function app.create_orders(jsonb, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------
-- release reservations for checkouts that were abandoned / expired
-- ---------------------------------------------------------------------------
create or replace function app.release_stale_reservations()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_released integer;
begin
  update public.inventory i
  set status = 'available', assigned_order_id = null, updated_at = now()
  from public.orders o
  where i.assigned_order_id = o.id
    and i.status = 'reserved'
    and o.status = 'pending'
    and o.created_at < now() - interval '2 hours';
  get diagnostics v_released = row_count;

  update public.orders
  set status = 'failed', updated_at = now()
  where status = 'pending' and created_at < now() - interval '2 hours';

  return v_released;
end;
$$;

revoke all on function app.release_stale_reservations() from public, anon, authenticated;

create or replace function public.release_stale_reservations()
returns integer
language sql
security definer
set search_path = public, app
as $$
  select app.release_stale_reservations();
$$;

revoke all on function public.release_stale_reservations() from public, anon, authenticated;
