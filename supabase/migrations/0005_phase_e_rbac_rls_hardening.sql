-- ============================================================================
-- MK TRADERS — MIGRATION 0005: PHASE E ADMIN SECURITY, RBAC & RLS HARDENING
-- Target: Supabase PostgreSQL 15+
-- Notes:
--   * Safe & idempotent (`CREATE OR REPLACE`, `DROP POLICY IF EXISTS`).
--   * NEVER disables Row Level Security on any table.
--   * Locks down SECURITY DEFINER RPC functions (`create_order_atomic`,
--     `claim_guest_order`) so anon/authenticated clients CANNOT call them
--     directly — ONLY the trusted Cloudflare Worker (`service_role`) can.
--   * Tightens overly broad SELECT policies on `inventory` and `product_media`.
--   * Enforces strict anti-escalation controls on `public.user_roles` including
--     last-super-admin protection and a privileged `bootstrap_first_super_admin`
--     SQL helper (executable ONLY by postgres / service_role).
--   * Makes `public.audit_logs` append-only (tamper-evident trigger blocking
--     UPDATE and DELETE) and ensures customers have zero access to audit logs.
--   * Preserves Phase C guest order cryptographic token security untouched.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. LOCK DOWN SECURITY DEFINER RPC FUNCTIONS TO SERVICE_ROLE ONLY
-- ----------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'create_order_atomic'
  ) then
    execute 'revoke all on function public.create_order_atomic(
      text, text, uuid, boolean, text, text, text, text, text, text,
      jsonb, text, text, text, text, text, text, text, numeric, numeric,
      text, numeric, numeric, numeric, text, text, jsonb, jsonb
    ) from public, anon, authenticated';

    execute 'grant execute on function public.create_order_atomic(
      text, text, uuid, boolean, text, text, text, text, text, text,
      jsonb, text, text, text, text, text, text, text, numeric, numeric,
      text, numeric, numeric, numeric, text, text, jsonb, jsonb
    ) to service_role';
  end if;

  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'claim_guest_order'
  ) then
    execute 'revoke all on function public.claim_guest_order(text, text, uuid) from public, anon, authenticated';
    execute 'grant execute on function public.claim_guest_order(text, text, uuid) to service_role';
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 2. ENSURE RLS REMAINS ENABLED (AND FORCED FOR TABLE OWNERS WHERE SAFE)
-- ----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.addresses enable row level security;
alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.product_images enable row level security;
alter table public.product_variants enable row level security;
alter table public.inventory enable row level security;
alter table public.carts enable row level security;
alter table public.cart_items enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.payments enable row level security;
alter table public.bulk_enquiries enable row level security;
alter table public.banners enable row level security;
alter table public.business_settings enable row level security;
alter table public.audit_logs enable row level security;
alter table public.product_media enable row level security;

-- ----------------------------------------------------------------------------
-- 3. TIGHTEN OVERLY BROAD POLICIES ON INVENTORY, PRODUCT MEDIA & PROFILES
-- ----------------------------------------------------------------------------

-- Inventory: public/customers may read stock ONLY for active variants of published products
drop policy if exists "inventory_public_read_stock" on public.inventory;
create policy "inventory_public_read_stock" on public.inventory
  for select using (
    public.is_admin()
    or exists (
      select 1
      from public.product_variants pv
      join public.products p on p.id = pv.product_id
      where pv.id = inventory.variant_id
        and pv.is_active = true
        and p.status = 'published'
    )
  );

-- Product Media: public may read ONLY approved public storefront folders
drop policy if exists "product_media_public_read" on public.product_media;
create policy "product_media_public_read" on public.product_media
  for select using (
    public.is_admin()
    or folder in ('products', 'categories', 'banners', 'uploads')
  );

-- Profiles: customers can read/update ONLY their own row; admins can read all
-- Admins can update customer metadata (e.g., account_type), customers cannot delete profiles
drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin" on public.profiles
  for select using (
    (auth.uid() is not null and auth.uid() = id)
    or public.is_admin()
  );

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert with check (auth.uid() is not null and auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (
    (auth.uid() is not null and auth.uid() = id)
    or public.is_admin()
  )
  with check (
    (auth.uid() is not null and auth.uid() = id)
    or public.is_admin()
  );

-- Addresses: strictly owner-scoped (with explicit authenticated check)
drop policy if exists "addresses_owner_all" on public.addresses;
create policy "addresses_owner_all" on public.addresses
  for all using (auth.uid() is not null and auth.uid() = user_id)
  with check (auth.uid() is not null and auth.uid() = user_id);

-- Carts & Cart Items: strictly owner-scoped (with explicit authenticated check)
drop policy if exists "carts_owner_all" on public.carts;
create policy "carts_owner_all" on public.carts
  for all using (auth.uid() is not null and auth.uid() = user_id)
  with check (auth.uid() is not null and auth.uid() = user_id);

drop policy if exists "cart_items_owner_all" on public.cart_items;
create policy "cart_items_owner_all" on public.cart_items
  for all using (
    auth.uid() is not null
    and exists (
      select 1 from public.carts c
      where c.id = cart_items.cart_id
        and c.user_id = auth.uid()
    )
  )
  with check (
    auth.uid() is not null
    and exists (
      select 1 from public.carts c
      where c.id = cart_items.cart_id
        and c.user_id = auth.uid()
    )
  );

-- Bulk Enquiries: NEVER publicly readable or directly writable by anon/customers
-- Customers may only SELECT enquiries explicitly linked to their own user_id;
-- All writes go through the server-validated Cloudflare Worker (service_role).
drop policy if exists "bulk_enquiries_select_own" on public.bulk_enquiries;
create policy "bulk_enquiries_select_own" on public.bulk_enquiries
  for select using (
    (auth.uid() is not null and user_id = auth.uid())
    or public.is_admin()
  );

drop policy if exists "bulk_enquiries_admin_all" on public.bulk_enquiries;
create policy "bulk_enquiries_admin_all" on public.bulk_enquiries
  for all using (public.is_admin())
  with check (public.is_admin());

-- Orders, Order Items & Payments:
--   * Guest orders (user_id IS NULL) are NEVER readable via anon/customer RLS.
--   * Customers can ONLY read their own authenticated orders (user_id = auth.uid()).
--   * Customers CANNOT insert, update, or delete orders, order_items, or payments.
--   * Only verified admins may update fulfillment/status on orders.
drop policy if exists "orders_select_own_or_admin" on public.orders;
create policy "orders_select_own_or_admin" on public.orders
  for select using (
    (auth.uid() is not null and user_id = auth.uid())
    or public.is_admin()
  );

drop policy if exists "orders_admin_update" on public.orders;
create policy "orders_admin_update" on public.orders
  for update using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "payments_select_own_or_admin" on public.payments;
create policy "payments_select_own_or_admin" on public.payments
  for select using (
    public.is_admin()
    or exists (
      select 1 from public.orders o
      where o.id = payments.order_id
        and auth.uid() is not null
        and o.user_id = auth.uid()
    )
  );

-- ----------------------------------------------------------------------------
-- 4. USER ROLES ANTI-ESCALATION & LAST-SUPER-ADMIN PROTECTION
-- ----------------------------------------------------------------------------
drop policy if exists "user_roles_select_own_or_admin" on public.user_roles;
create policy "user_roles_select_own_or_admin" on public.user_roles
  for select using (
    (auth.uid() is not null and auth.uid() = user_id)
    or public.is_admin()
  );

drop policy if exists "user_roles_super_admin_manage" on public.user_roles;
create policy "user_roles_super_admin_manage" on public.user_roles
  for all using (public.is_super_admin())
  with check (public.is_super_admin());

-- Prevent removing or downgrading the last remaining super_admin in the database
create or replace function public.prevent_last_super_admin_removal()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_remaining integer;
begin
  if old.role = 'super_admin' and (tg_op = 'DELETE' or new.role <> 'super_admin') then
    select count(*) into v_remaining
    from public.user_roles
    where role = 'super_admin'
      and id <> old.id;

    if v_remaining = 0 then
      raise exception 'Cannot remove or downgrade the last remaining super_admin account.';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_prevent_last_super_admin_removal on public.user_roles;
create trigger trg_prevent_last_super_admin_removal
  before update or delete on public.user_roles
  for each row execute function public.prevent_last_super_admin_removal();

-- ----------------------------------------------------------------------------
-- 5. TAMPER-EVIDENT AUDIT LOGS (APPEND-ONLY)
-- ----------------------------------------------------------------------------
drop policy if exists "audit_logs_admin_read" on public.audit_logs;
create policy "audit_logs_admin_read" on public.audit_logs
  for select using (public.is_admin());

create or replace function public.prevent_audit_log_mutation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'Audit logs are append-only and cannot be modified or deleted.';
end;
$$;

drop trigger if exists trg_prevent_audit_log_mutation on public.audit_logs;
create trigger trg_prevent_audit_log_mutation
  before update or delete on public.audit_logs
  for each row execute function public.prevent_audit_log_mutation();

-- ----------------------------------------------------------------------------
-- 6. TRUSTED FIRST-ADMINISTRATOR BOOTSTRAP HELPER (SQL EDITOR / SERVICE_ROLE ONLY)
--    Usage in Supabase SQL Editor after the owner signs up via /signup:
--      select public.bootstrap_first_super_admin('owner@mktraders.in');
-- ----------------------------------------------------------------------------
create or replace function public.bootstrap_first_super_admin(p_email text)
returns table (
  user_id uuid,
  email text,
  assigned_role text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_email text;
begin
  if p_email is null or length(trim(p_email)) < 5 then
    raise exception 'A valid registered account email is required.';
  end if;

  select u.id, lower(u.email)
    into v_user_id, v_email
  from auth.users u
  where lower(u.email) = lower(trim(p_email))
  limit 1;

  if v_user_id is null then
    raise exception 'No Supabase Auth user found with email %. Register the account first, then run bootstrap_first_super_admin.', p_email;
  end if;

  insert into public.user_roles (user_id, role, assigned_by)
  values (v_user_id, 'super_admin', v_user_id)
  on conflict (user_id, role) do nothing;

  insert into public.audit_logs (actor_user_id, actor_role, action, entity_type, entity_id, changes)
  values (
    v_user_id,
    'system',
    'bootstrap_super_admin_assigned',
    'role',
    v_user_id::text,
    jsonb_build_object('role', 'super_admin', 'method', 'sql_bootstrap')
  );

  return query select v_user_id, v_email, 'super_admin'::text;
end;
$$;

revoke all on function public.bootstrap_first_super_admin(text) from public, anon, authenticated;
grant execute on function public.bootstrap_first_super_admin(text) to service_role;
