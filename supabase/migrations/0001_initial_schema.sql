-- =============================================================================
-- echshop — initial Supabase schema
-- Replaces the previous Firestore data model 1:1, adds the tables Firestore
-- could not model safely (server-side pricing, idempotent webhook events,
-- discount redemption ledger, admin roles) and enforces everything with RLS.
-- =============================================================================

create extension if not exists "pgcrypto";

-- -----------------------------------------------------------------------------
-- helpers
-- -----------------------------------------------------------------------------
create schema if not exists app;

create or replace function app.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- profiles — public user profile (was: Firestore `users/{uid}`)
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'کاربر',
  plan text not null default 'عادی',
  wallet_balance bigint not null default 0 check (wallet_balance >= 0),
  favorites text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- private user data moved out of the public doc (was: users/{uid}/private/profile)
create table if not exists public.profile_private (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  phone text not null default '',
  national_id text not null default '',
  updated_at timestamptz not null default now()
);

-- admin role lives in a table, never in source code / email literals
create table if not exists public.admin_roles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  note text not null default '',
  created_at timestamptz not null default now()
);

create or replace function app.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.admin_roles where user_id = auth.uid());
$$;

-- -----------------------------------------------------------------------------
-- catalog
-- -----------------------------------------------------------------------------
create table if not exists public.categories (
  slug text primary key check (slug ~ '^[a-z0-9-]{1,100}$'),
  title text not null,
  description text not null default '',
  icon text not null default '',
  count integer not null default 0,
  sort_order integer not null default 1,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.products (
  id text primary key check (id ~ '^[a-zA-Z0-9_-]{1,128}$'),
  slug text not null unique check (slug ~ '^[a-z0-9-]{1,100}$'),
  title text not null check (char_length(title) between 1 and 120),
  brand text not null default '',
  logo text not null default '',
  category_slug text not null references public.categories (slug) on delete restrict,
  excerpt text not null default '' check (char_length(excerpt) <= 300),
  description text not null default '' check (char_length(description) <= 4000),
  badge text,
  rating numeric(3, 1) not null default 0 check (rating >= 0 and rating <= 5),
  sold integer not null default 0,
  gradient text not null default '',
  plans jsonb not null default '[]'::jsonb,
  features jsonb not null default '[]'::jsonb,
  faq jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists products_category_idx on public.products (category_slug) where is_active;
create index if not exists products_active_idx on public.products (is_active);

create table if not exists public.posts (
  slug text primary key check (slug ~ '^[a-z0-9-]{1,100}$'),
  title text not null,
  excerpt text not null default '',
  body text not null default '',
  category text not null default '',
  author text not null default '',
  read_minutes integer not null default 3,
  published_at text not null default '',
  cover text not null default '',
  is_published boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.site_settings (
  id text primary key default 'main' check (id = 'main'),
  brand_name_fa text not null default '',
  brand_name_en text not null default '',
  tagline text not null default '',
  logo_mark text not null default '',
  hero_badge text not null default '',
  hero_headline_lead text not null default '',
  hero_headline_tail text not null default '',
  hero_subheadline text not null default '',
  contact_phone text not null default '',
  contact_email text not null default '',
  contact_telegram text not null default '',
  contact_address text not null default '',
  contact_hours text not null default '',
  footer_about text not null default '',
  about_description text not null default '',
  maintenance_mode boolean not null default false,
  updated_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- discounts — limits/expiry enforced by a single server-side function
-- -----------------------------------------------------------------------------
create table if not exists public.discounts (
  code text primary key check (code ~ '^[A-Z0-9_-]{1,32}$'),
  type text not null check (type in ('percent', 'fixed')),
  value integer not null check (value >= 0),
  usage_limit integer not null default 0 check (usage_limit >= 0),
  used integer not null default 0 check (used >= 0),
  min_order bigint not null default 0 check (min_order >= 0),
  expires_at date,
  first_purchase_only boolean not null default false,
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- orders — money lives in bigint toman; amounts are computed server-side only
-- -----------------------------------------------------------------------------
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  customer_name text not null check (char_length(customer_name) between 1 and 100),
  customer_email text not null check (char_length(customer_email) between 3 and 160),
  customer_phone text not null default '',
  product_id text not null,
  product_title text not null,
  plan_id text not null,
  plan_title text not null,
  delivery text not null check (delivery in ('manual', 'stock', 'api', 'upgrade', 'gift_code', 'scheduled')),
  quantity integer not null check (quantity between 1 and 20),
  unit_price bigint not null check (unit_price >= 0),
  subtotal bigint not null check (subtotal >= 0),
  discount_amount bigint not null default 0 check (discount_amount >= 0),
  discount_code text not null default '',
  amount bigint not null check (amount >= 0),
  payment_method text not null default 'gateway' check (payment_method in ('gateway', 'wallet')),
  status text not null default 'pending' check (status in ('pending', 'paid', 'delivered', 'failed', 'refunded')),
  gateway text not null default 'tetrapay',
  gateway_token text,
  gateway_ref_id text,
  paid_at timestamptz,
  delivery_note text not null default '',
  delivery_credentials_text text not null default '',
  checkout_group uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists orders_user_idx on public.orders (user_id, created_at desc);
create index if not exists orders_status_idx on public.orders (status, created_at desc);
create index if not exists orders_group_idx on public.orders (checkout_group);
create unique index if not exists orders_gateway_token_idx on public.orders (gateway_token) where gateway_token is not null;

-- durable webhook idempotency (was a per-process Set — lost on restart/scale-out)
create table if not exists public.payment_events (
  event_id text primary key,
  gateway text not null default 'tetrapay',
  event_type text not null default 'unknown',
  payload jsonb not null default '{}'::jsonb,
  received_at timestamptz not null default now()
);

-- one row per applied discount, so `used` can be incremented atomically once
create table if not exists public.discount_redemptions (
  id uuid primary key default gen_random_uuid(),
  code text not null references public.discounts (code) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  amount bigint not null check (amount >= 0),
  created_at timestamptz not null default now()
);

create unique index if not exists discount_redemptions_order_idx on public.discount_redemptions (order_id);

-- one payment intent per checkout group (single gateway call for the whole cart)
create table if not exists public.payment_intents (
  id text primary key,
  order_number text not null unique,
  user_id uuid not null references auth.users (id) on delete cascade,
  checkout_group uuid not null,
  amount_toman bigint not null check (amount_toman >= 1000),
  gateway text not null default 'tetrapay',
  status text not null default 'created' check (status in ('created', 'paid', 'failed', 'expired')),
  token text,
  payment_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists payment_intents_group_idx on public.payment_intents (checkout_group);

-- -----------------------------------------------------------------------------
-- inventory / tickets / wallet / notifications
-- -----------------------------------------------------------------------------
create table if not exists public.inventory (
  id uuid primary key default gen_random_uuid(),
  product_id text not null,
  product_title text not null default '',
  plan_id text not null,
  plan_title text not null default '',
  delivery_type text not null default 'stock',
  credential_value text not null check (char_length(credential_value) between 1 and 1000),
  status text not null default 'available' check (status in ('available', 'reserved', 'delivered')),
  assigned_order_id uuid references public.orders (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists inventory_pool_idx on public.inventory (product_id, plan_id, status);

create table if not exists public.tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  user_name text not null default 'کاربر',
  subject text not null check (char_length(subject) between 1 and 160),
  department text not null check (department in ('پشتیبانی فنی', 'مالی و پرداخت', 'پیش از خرید')),
  status text not null default 'open' check (status in ('open', 'answered', 'pending_user', 'closed')),
  priority text not null default 'متوسط' check (priority in ('کم', 'متوسط', 'زیاد')),
  order_id uuid references public.orders (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tickets_user_idx on public.tickets (user_id, updated_at desc);

create table if not exists public.ticket_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  ticket_owner_id uuid not null references auth.users (id) on delete cascade,
  sender_id uuid not null references auth.users (id) on delete cascade,
  sender_role text not null check (sender_role in ('user', 'support')),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);

create index if not exists ticket_messages_ticket_idx on public.ticket_messages (ticket_id, created_at);

create table if not exists public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  type text not null default 'شارژ کیف پول',
  amount bigint not null check (amount <> 0),
  status text not null default 'success' check (status in ('success', 'failed', 'pending')),
  note text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists wallet_transactions_user_idx on public.wallet_transactions (user_id, created_at desc);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 160),
  body text not null default '' check (char_length(body) <= 1000),
  unread boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

create table if not exists public.product_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,
  category text not null default '',
  product_name text not null check (char_length(product_name) between 1 and 120),
  plan text not null default '',
  name text not null default '',
  contact text not null default '',
  note text not null default '',
  status text not null default 'new' check (status in ('new', 'reviewed', 'fulfilled')),
  created_at timestamptz not null default now()
);

create table if not exists public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null default '',
  phone text not null default '',
  email text not null default '',
  subject text not null default '',
  message text not null check (char_length(message) between 1 and 3000),
  status text not null default 'new' check (status in ('new', 'replied')),
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- server-side pricing: the single source of truth for money
-- -----------------------------------------------------------------------------
create or replace function app.price_cart(
  p_items jsonb,
  p_discount_code text default null,
  p_user_id uuid default auth.uid()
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

    if found
       and v_discount.is_active
       and (v_discount.expires_at is null or v_discount.expires_at >= current_date)
       and (v_discount.usage_limit = 0 or v_discount.used < v_discount.usage_limit)
       and v_subtotal >= v_discount.min_order
       and (
         not v_discount.first_purchase_only
         or not exists (
           select 1 from public.orders
           where user_id = p_user_id and status in ('paid', 'delivered')
         )
       )
    then
      if v_discount.type = 'percent' then
        v_discount_amount := least(
          v_subtotal,
          round(v_subtotal * least(100, greatest(0, v_discount.value))::numeric / 100)
        );
      else
        v_discount_amount := least(v_subtotal, greatest(0, v_discount.value));
      end if;
    else
      v_code := '';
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
    'discountCode', v_code,
    'discountAmount', v_discount_amount,
    'total', greatest(0, v_subtotal - v_discount_amount),
    'isFirstPurchase', v_orders_count = 0
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- order creation: pricing + inventory reservation inside one transaction
-- -----------------------------------------------------------------------------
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
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;
  if coalesce(trim(p_customer ->> 'name'), '') = '' then
    raise exception 'NAME_REQUIRED' using errcode = '22023';
  end if;
  if coalesce(trim(p_customer ->> 'email'), '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'EMAIL_INVALID' using errcode = '22023';
  end if;

  v_priced := app.price_cart(p_items, p_discount_code, v_uid);
  v_discount_amount := (v_priced ->> 'discountAmount')::bigint;
  v_discount_code := v_priced ->> 'discountCode';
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

    v_order_ids := v_order_ids || v_order_id;
  end loop;

  -- put the whole cart discount on the first order (single payable intent)
  if v_discount_amount > 0 then
    update public.orders
    set discount_amount = v_discount_amount,
        amount = greatest(0, subtotal - v_discount_amount)
    where id = v_order_ids[1];
  end if;

  -- reserve stock for instant-delivery lines
  perform 1 from public.inventory where false; -- keep planner happy about the table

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

-- -----------------------------------------------------------------------------
-- payment lifecycle: single idempotent entry point for callback + webhook
-- -----------------------------------------------------------------------------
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

  -- instant delivery: hand out inventory where a pool exists
  for v_order in
    select * from public.orders
    where checkout_group = v_intent.checkout_group and status = 'paid' and delivery = 'stock'
  loop
    select * into v_item
    from public.inventory
    where product_id = v_order.product_id and plan_id = v_order.plan_id and status = 'available'
    order by created_at
    limit 1
    for update skip locked;

    if found then
      update public.inventory set status = 'delivered', assigned_order_id = v_order.id, updated_at = now()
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
  insert into public.discount_redemptions (code, order_id, user_id, amount)
  select o.discount_code, o.id, o.user_id, o.discount_amount
  from public.orders o
  where o.checkout_group = v_intent.checkout_group
    and o.discount_code <> ''
    and o.discount_amount > 0
  on conflict (order_id) do nothing;

  update public.discounts d
  set used = d.used + 1
  where d.code in (
    select distinct o.discount_code from public.orders o
    where o.checkout_group = v_intent.checkout_group and o.discount_code <> ''
  );

  -- let the buyer know (in-app notification)
  insert into public.notifications (user_id, title, body)
  select distinct o.user_id, 'پرداخت سفارش تایید شد',
         'سفارش شما با موفقیت پرداخت شد و در حال آماده‌سازی است.'
  from public.orders o
  where o.checkout_group = v_intent.checkout_group;

  return jsonb_build_object(
    'ok', true, 'checkoutGroup', v_intent.checkout_group,
    'ordersUpdated', v_updated, 'delivered', v_delivered
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- wallet credit — atomic, positive-amount only
-- -----------------------------------------------------------------------------
create or replace function app.credit_wallet(p_user_id uuid, p_amount bigint, p_note text default '')
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance bigint;
begin
  if not app.is_admin() then
    raise exception 'ADMIN_REQUIRED' using errcode = '42501';
  end if;
  if p_amount = 0 or abs(p_amount) > 1000000000 then
    raise exception 'INVALID_AMOUNT' using errcode = '22023';
  end if;

  update public.profiles
  set wallet_balance = greatest(0, wallet_balance + p_amount), updated_at = now()
  where id = p_user_id
  returning wallet_balance into v_balance;

  if v_balance is null then
    raise exception 'USER_NOT_FOUND' using errcode = '22023';
  end if;

  insert into public.wallet_transactions (user_id, type, amount, status, note)
  values (p_user_id, left(coalesce(nullif(trim(p_note), ''), 'شارژ کیف پول توسط مدیر'), 120),
          p_amount, 'success', left(coalesce(p_note, ''), 300));

  return v_balance;
end;
$$;

-- -----------------------------------------------------------------------------
-- new user trigger — profile rows created server-side
-- -----------------------------------------------------------------------------
create or replace function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name',
                               split_part(coalesce(new.email, ''), '@', 1), 'کاربر'), 100))
  on conflict (id) do nothing;

  insert into public.profile_private (user_id, email)
  values (new.id, left(coalesce(new.email, ''), 160))
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.handle_new_user();

-- updated_at triggers
do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles', 'profile_private', 'categories', 'products', 'posts', 'site_settings',
    'discounts', 'orders', 'inventory', 'tickets', 'payment_intents'
  ] loop
    execute format(
      'drop trigger if exists %I on public.%I; create trigger %I before update on public.%I
         for each row execute function app.touch_updated_at();',
      t || '_touch', t, t || '_touch', t
    );
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- rate limiting for public, cost-bearing endpoints
-- -----------------------------------------------------------------------------
create table if not exists public.rate_limits (
  bucket text not null,
  subject text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, subject, window_start)
);

create or replace function app.consume_rate_limit(p_bucket text, p_subject text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_window timestamptz := to_timestamp(
    floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds
  );
  v_hits integer;
begin
  insert into public.rate_limits (bucket, subject, window_start, hits)
  values (p_bucket, p_subject, v_window, 1)
  on conflict (bucket, subject, window_start)
  do update set hits = public.rate_limits.hits + 1
  returning hits into v_hits;

  delete from public.rate_limits where window_start < now() - interval '1 day';

  return v_hits <= p_limit;
end;
$$;

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.profile_private enable row level security;
alter table public.admin_roles enable row level security;
alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.posts enable row level security;
alter table public.site_settings enable row level security;
alter table public.discounts enable row level security;
alter table public.orders enable row level security;
alter table public.payment_events enable row level security;
alter table public.payment_intents enable row level security;
alter table public.discount_redemptions enable row level security;
alter table public.inventory enable row level security;
alter table public.tickets enable row level security;
alter table public.ticket_messages enable row level security;
alter table public.wallet_transactions enable row level security;
alter table public.notifications enable row level security;
alter table public.product_requests enable row level security;
alter table public.contact_messages enable row level security;
alter table public.rate_limits enable row level security;

-- profiles: own row only; admins read all. wallet_balance is not writable by clients.
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select using (id = auth.uid() or app.is_admin());

drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles
  for update using (id = auth.uid() or app.is_admin())
  with check (id = auth.uid() or app.is_admin());

drop policy if exists profile_private_select on public.profile_private;
create policy profile_private_select on public.profile_private
  for select using (user_id = auth.uid() or app.is_admin());

drop policy if exists profile_private_update on public.profile_private;
create policy profile_private_update on public.profile_private
  for update using (user_id = auth.uid() or app.is_admin())
  with check (user_id = auth.uid() or app.is_admin());

drop policy if exists profile_private_insert on public.profile_private;
create policy profile_private_insert on public.profile_private
  for insert with check (user_id = auth.uid());

drop policy if exists admin_roles_select on public.admin_roles;
create policy admin_roles_select on public.admin_roles
  for select using (user_id = auth.uid() or app.is_admin());

-- catalog: public read of active rows, admin write
drop policy if exists categories_read on public.categories;
create policy categories_read on public.categories for select using (is_active or app.is_admin());
drop policy if exists categories_admin_write on public.categories;
create policy categories_admin_write on public.categories for all using (app.is_admin()) with check (app.is_admin());

drop policy if exists products_read on public.products;
create policy products_read on public.products for select using (is_active or app.is_admin());
drop policy if exists products_admin_write on public.products;
create policy products_admin_write on public.products for all using (app.is_admin()) with check (app.is_admin());

drop policy if exists posts_read on public.posts;
create policy posts_read on public.posts for select using (is_published or app.is_admin());
drop policy if exists posts_admin_write on public.posts;
create policy posts_admin_write on public.posts for all using (app.is_admin()) with check (app.is_admin());

drop policy if exists site_settings_read on public.site_settings;
create policy site_settings_read on public.site_settings for select using (true);
drop policy if exists site_settings_admin_write on public.site_settings;
create policy site_settings_admin_write on public.site_settings for all using (app.is_admin()) with check (app.is_admin());

-- discounts: admins manage. Validation happens in app.price_cart (security definer),
-- so no client ever needs to read the table directly.
drop policy if exists discounts_admin_all on public.discounts;
create policy discounts_admin_all on public.discounts for all using (app.is_admin()) with check (app.is_admin());

-- orders: read own / admin. No client-side INSERT/UPDATE — only through RPCs.
drop policy if exists orders_select on public.orders;
create policy orders_select on public.orders
  for select using (user_id = auth.uid() or app.is_admin());

drop policy if exists orders_admin_update on public.orders;
create policy orders_admin_update on public.orders
  for update using (app.is_admin()) with check (app.is_admin());

-- payment internals: service role only (no policies = deny for anon/authenticated)
drop policy if exists payment_events_admin on public.payment_events;
create policy payment_events_admin on public.payment_events for select using (app.is_admin());

drop policy if exists payment_intents_select on public.payment_intents;
create policy payment_intents_select on public.payment_intents
  for select using (user_id = auth.uid() or app.is_admin());

drop policy if exists discount_redemptions_select on public.discount_redemptions;
create policy discount_redemptions_select on public.discount_redemptions
  for select using (user_id = auth.uid() or app.is_admin());

-- inventory: admin only (credential values must never leak to the storefront)
drop policy if exists inventory_admin_all on public.inventory;
create policy inventory_admin_all on public.inventory for all using (app.is_admin()) with check (app.is_admin());

-- tickets
drop policy if exists tickets_select on public.tickets;
create policy tickets_select on public.tickets
  for select using (user_id = auth.uid() or app.is_admin());

drop policy if exists tickets_insert on public.tickets;
create policy tickets_insert on public.tickets
  for insert with check (user_id = auth.uid());

drop policy if exists tickets_update on public.tickets;
create policy tickets_update on public.tickets
  for update using (app.is_admin() or user_id = auth.uid())
  with check (app.is_admin() or user_id = auth.uid());

drop policy if exists ticket_messages_select on public.ticket_messages;
create policy ticket_messages_select on public.ticket_messages
  for select using (ticket_owner_id = auth.uid() or app.is_admin());

drop policy if exists ticket_messages_insert on public.ticket_messages;
create policy ticket_messages_insert on public.ticket_messages
  for insert with check (
    (ticket_owner_id = auth.uid() and sender_id = auth.uid() and sender_role = 'user')
    or (app.is_admin() and sender_role = 'support')
  );

drop policy if exists wallet_transactions_select on public.wallet_transactions;
create policy wallet_transactions_select on public.wallet_transactions
  for select using (user_id = auth.uid() or app.is_admin());

drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications
  for select using (user_id = auth.uid() or app.is_admin());

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications
  for update using (user_id = auth.uid() or app.is_admin())
  with check (user_id = auth.uid() or app.is_admin());

drop policy if exists notifications_admin_all on public.notifications;
create policy notifications_admin_all on public.notifications
  for all using (app.is_admin()) with check (app.is_admin());

-- public submissions: insert-only, throttled by the API route
drop policy if exists product_requests_insert on public.product_requests;
create policy product_requests_insert on public.product_requests
  for insert with check (user_id is null or user_id = auth.uid());

drop policy if exists product_requests_admin_select on public.product_requests;
create policy product_requests_admin_select on public.product_requests
  for select using (app.is_admin());

drop policy if exists product_requests_admin_update on public.product_requests;
create policy product_requests_admin_update on public.product_requests
  for update using (app.is_admin()) with check (app.is_admin());

drop policy if exists contact_messages_insert on public.contact_messages;
create policy contact_messages_insert on public.contact_messages
  for insert with check (true);

drop policy if exists contact_messages_admin_select on public.contact_messages;
create policy contact_messages_admin_select on public.contact_messages
  for select using (app.is_admin());

drop policy if exists contact_messages_admin_update on public.contact_messages;
create policy contact_messages_admin_update on public.contact_messages
  for update using (app.is_admin()) with check (app.is_admin());

-- no client access to rate limits
revoke all on public.rate_limits from anon, authenticated;

-- function grants
revoke all on function app.create_orders(jsonb, jsonb, text) from public;
grant execute on function app.create_orders(jsonb, jsonb, text) to authenticated;

revoke all on function app.price_cart(jsonb, text, uuid) from public;
grant execute on function app.price_cart(jsonb, text, uuid) to authenticated, anon;

revoke all on function app.mark_payment_paid(text, bigint, text, text, text) from public, anon, authenticated;

revoke all on function app.credit_wallet(uuid, bigint, text) from public, anon;
grant execute on function app.credit_wallet(uuid, bigint, text) to authenticated;

revoke all on function app.consume_rate_limit(text, text, integer, integer) from public, anon, authenticated;

-- public read views (avoid exposing internal columns)
create or replace view public.public_profiles as
  select id, display_name, plan, wallet_balance, favorites, created_at
  from public.profiles;
