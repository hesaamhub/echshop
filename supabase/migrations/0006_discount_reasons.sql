-- =============================================================================
-- 0006 price_cart: explain WHY a discount code was rejected
--
-- Before: an invalid/expired/limit-reached code silently produced
-- `discountAmount: 0`, and the UI could only say "code applied" or nothing.
-- Now the function returns `discountReason` so the cart and checkout can show
-- an actionable Persian message, and `discountAmount` stays authoritative.
--
-- Reasons: NOT_FOUND | INACTIVE | EXPIRED | LIMIT_REACHED | MIN_ORDER |
--          FIRST_PURCHASE_ONLY | (null when applied)
-- =============================================================================

create or replace function app.price_cart(
  p_items jsonb,
  p_discount_code text default null,
  p_user_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_product public.products;
  v_plan jsonb;
  v_qty integer;
  v_unit bigint;
  v_subtotal bigint := 0;
  v_lines jsonb := '[]'::jsonb;
  v_discount public.discounts;
  v_discount_amount bigint := 0;
  v_orders_count integer := 0;
  v_code text := upper(trim(coalesce(p_discount_code, '')));
  v_reason text := null;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'EMPTY_CART' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 20 then
    raise exception 'TOO_MANY_LINES' using errcode = '22023';
  end if;

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_qty := coalesce((v_item ->> 'quantity')::integer, 0);
    if v_qty < 1 or v_qty > 20 then
      raise exception 'INVALID_QUANTITY' using errcode = '22023';
    end if;

    select * into v_product
    from public.products
    where id = (v_item ->> 'productId') and is_active;

    if not found then
      raise exception 'PRODUCT_NOT_FOUND: %', (v_item ->> 'productId') using errcode = '22023';
    end if;

    select value into v_plan
    from jsonb_array_elements(v_product.plans)
    where value ->> 'id' = (v_item ->> 'planId')
    limit 1;

    if v_plan is null then
      raise exception 'PLAN_NOT_FOUND: %', (v_item ->> 'planId') using errcode = '22023';
    end if;

    v_unit := greatest(0, round(coalesce((v_plan ->> 'price')::numeric, 0)));
    v_subtotal := v_subtotal + v_unit * v_qty;

    v_lines := v_lines || jsonb_build_object(
      'productId', v_product.id,
      'productTitle', v_product.title,
      'planId', v_plan ->> 'id',
      'planTitle', coalesce(v_plan ->> 'title', ''),
      'delivery', coalesce(v_plan ->> 'delivery', 'manual'),
      'quantity', v_qty,
      'unitPrice', v_unit,
      'lineTotal', v_unit * v_qty
    );
  end loop;

  if v_code <> '' then
    select * into v_discount from public.discounts where code = v_code;

    if not found then
      v_reason := 'NOT_FOUND';
    elsif not v_discount.is_active then
      v_reason := 'INACTIVE';
    elsif v_discount.expires_at is not null and v_discount.expires_at < current_date then
      v_reason := 'EXPIRED';
    elsif v_discount.usage_limit > 0 and v_discount.used >= v_discount.usage_limit then
      v_reason := 'LIMIT_REACHED';
    elsif v_subtotal < v_discount.min_order then
      v_reason := 'MIN_ORDER';
    elsif v_discount.first_purchase_only
      and p_user_id is not null
      and exists (
        select 1 from public.orders
        where user_id = p_user_id and status in ('paid', 'delivered')
      )
    then
      v_reason := 'FIRST_PURCHASE_ONLY';
    else
      if v_discount.type = 'percent' then
        v_discount_amount := least(
          v_subtotal,
          round(v_subtotal * least(100, greatest(0, v_discount.value))::numeric / 100)
        );
      else
        v_discount_amount := least(v_subtotal, greatest(0, v_discount.value));
      end if;
      if v_discount_amount <= 0 then
        v_reason := 'MIN_ORDER';
        v_discount_amount := 0;
      end if;
    end if;
  end if;

  if p_user_id is not null then
    select count(*) into v_orders_count
    from public.orders
    where user_id = p_user_id and status in ('paid', 'delivered');
  end if;

  return jsonb_build_object(
    'lines', v_lines,
    'subtotal', v_subtotal,
    'discountCode', case when v_reason is null then v_code else '' end,
    'discountAmount', v_discount_amount,
    'discountReason', v_reason,
    'discountMinOrder', coalesce((select min_order from public.discounts where code = v_code), 0),
    'total', greatest(0, v_subtotal - v_discount_amount),
    'isFirstPurchase', v_orders_count = 0
  );
end;
$$;

revoke all on function app.price_cart(jsonb, text, uuid) from public, anon;
grant execute on function app.price_cart(jsonb, text, uuid) to anon, authenticated;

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

revoke all on function public.price_cart(jsonb, text, uuid) from public, anon;
grant execute on function public.price_cart(jsonb, text, uuid) to anon, authenticated;
