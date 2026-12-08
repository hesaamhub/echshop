-- =============================================================================
-- 0007 public insert hardening
--
-- `contact_messages` and `product_requests` accept anonymous INSERTs from the
-- storefront. RLS only checked ownership, so an attacker could post 10 MB bodies
-- or invalid emails straight into admin inboxes. A BEFORE trigger now enforces
-- the same bounds the UI uses (and returns friendly error codes).
-- =============================================================================

create or replace function public.guard_public_insert()
returns trigger
language plpgsql
as $$
declare
  v_len integer;
begin
  if tg_table_name = 'contact_messages' then
    if coalesce(trim(new.name), '') = ''
       or coalesce(trim(new.subject), '') = ''
       or coalesce(trim(new.message), '') = '' then
      raise exception 'REQUIRED_FIELDS' using errcode = '22023';
    end if;
    if char_length(new.name) > 100
       or char_length(new.subject) > 140
       or char_length(new.message) > 3000 then
      raise exception 'FIELD_TOO_LONG' using errcode = '22023';
    end if;
    if new.email is not null and new.email <> ''
       and new.email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
      raise exception 'EMAIL_INVALID' using errcode = '22023';
    end if;
  elsif tg_table_name = 'product_requests' then
    if coalesce(trim(new.name), '') = ''
       or coalesce(trim(new.product_name), '') = '' then
      raise exception 'REQUIRED_FIELDS' using errcode = '22023';
    end if;
    if char_length(new.product_name) > 120
       or char_length(new.contact) > 160
       or char_length(new.note) > 1000 then
      raise exception 'FIELD_TOO_LONG' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists contact_messages_guard on public.contact_messages;
create trigger contact_messages_guard
  before insert or update on public.contact_messages
  for each row execute function public.guard_public_insert();

drop trigger if exists product_requests_guard on public.product_requests;
create trigger product_requests_guard
  before insert or update on public.product_requests
  for each row execute function public.guard_public_insert();

create index if not exists tickets_user_created_idx
  on public.tickets (user_id, created_at desc);

create index if not exists orders_checkout_group_status_idx
  on public.orders (checkout_group, status);
