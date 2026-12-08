-- =============================================================================
-- 0008 bootstrap helper: is there an admin yet?
--
-- `claim_first_admin()` can only succeed while `admin_roles` is empty. Without a
-- way to ask, a freshly deployed instance shows "دسترسی غیرمجاز" to the owner
-- with no hint that they simply need to claim the role.
-- =============================================================================

create or replace function public.has_first_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.admin_roles);
$$;

revoke all on function public.has_first_admin() from public;
grant execute on function public.has_first_admin() to anon, authenticated;
