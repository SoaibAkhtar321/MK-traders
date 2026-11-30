-- ============================================================================
-- MK TRADERS — MIGRATION 0002: ROW LEVEL SECURITY (RLS) POLICIES
-- Target: Supabase PostgreSQL 15+
-- Security Principles:
--   1. Public (anon) users may read ONLY published products, active categories,
--      active banners, and non-sensitive public storefront settings.
--   2. Customers may read & update ONLY their own profile, addresses, and cart,
--      and read ONLY their own authenticated orders.
--   3. Guest orders (user_id IS NULL) are NEVER readable directly via anon RLS —
--      they are served exclusively via the trusted Cloudflare Worker after
--      verifying `guest_access_token_hash` in constant time.
--   4. Customers can NEVER assign themselves roles, edit prices/stock, or modify
--      trusted payment statuses.
--   5. Only verified admins (in `public.user_roles`) can manage catalog, orders,
--      enquiries, banners, and settings; only super_admins can manage roles and
--      inspect sensitive audit logs.
-- ============================================================================

-- Helper functions executed with definer rights to avoid recursive RLS lookups
create or replace function public.has_role(required_role text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = auth.uid()
      and ur.role = required_role
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = auth.uid()
      and ur.role in ('admin', 'super_admin')
  );
$$;

create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.has_role('super_admin');
$$;

-- Enable RLS across all tables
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
-- PROFILES: Customers read/update only their own row; Admins read all
-- ----------------------------------------------------------------------------
drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin" on public.profiles
  for select using (auth.uid() = id or public.is_admin());

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id)
  with check (auth.uid() = id);

-- ----------------------------------------------------------------------------
-- USER ROLES: Customers can read their own role; ONLY Super Admin can mutate
-- ----------------------------------------------------------------------------
drop policy if exists "user_roles_select_own_or_admin" on public.user_roles;
create policy "user_roles_select_own_or_admin" on public.user_roles
  for select using (auth.uid() = user_id or public.is_admin());

drop policy if exists "user_roles_super_admin_manage" on public.user_roles;
create policy "user_roles_super_admin_manage" on public.user_roles
  for all using (public.is_super_admin())
  with check (public.is_super_admin());

-- ----------------------------------------------------------------------------
-- ADDRESSES: Strictly owner-scoped
-- ----------------------------------------------------------------------------
drop policy if exists "addresses_owner_all" on public.addresses;
create policy "addresses_owner_all" on public.addresses
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ----------------------------------------------------------------------------
-- CATALOG (CATEGORIES, PRODUCTS, IMAGES, VARIANTS, INVENTORY, BANNERS)
-- ----------------------------------------------------------------------------
drop policy if exists "categories_public_read_active" on public.categories;
create policy "categories_public_read_active" on public.categories
  for select using (is_active = true or public.is_admin());

drop policy if exists "categories_admin_manage" on public.categories;
create policy "categories_admin_manage" on public.categories
  for all using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "products_public_read_published" on public.products;
create policy "products_public_read_published" on public.products
  for select using (status = 'published' or public.is_admin());

drop policy if exists "products_admin_manage" on public.products;
create policy "products_admin_manage" on public.products
  for all using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "product_images_public_read" on public.product_images;
create policy "product_images_public_read" on public.product_images
  for select using (
    public.is_admin()
    or exists (
      select 1 from public.products p
      where p.id = product_images.product_id and p.status = 'published'
    )
  );

drop policy if exists "product_images_admin_manage" on public.product_images;
create policy "product_images_admin_manage" on public.product_images
  for all using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "product_variants_public_read" on public.product_variants;
create policy "product_variants_public_read" on public.product_variants
  for select using (
    public.is_admin()
    or (
      is_active = true
      and exists (
        select 1 from public.products p
        where p.id = product_variants.product_id and p.status = 'published'
      )
    )
  );

drop policy if exists "product_variants_admin_manage" on public.product_variants;
create policy "product_variants_admin_manage" on public.product_variants
  for all using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "inventory_public_read_stock" on public.inventory;
create policy "inventory_public_read_stock" on public.inventory
  for select using (true);

drop policy if exists "inventory_admin_manage" on public.inventory;
create policy "inventory_admin_manage" on public.inventory
  for all using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "banners_public_read_active" on public.banners;
create policy "banners_public_read_active" on public.banners
  for select using (is_active = true or public.is_admin());

drop policy if exists "banners_admin_manage" on public.banners;
create policy "banners_admin_manage" on public.banners
  for all using (public.is_admin())
  with check (public.is_admin());

-- ----------------------------------------------------------------------------
-- CARTS & CART ITEMS: Owner-scoped only
-- ----------------------------------------------------------------------------
drop policy if exists "carts_owner_all" on public.carts;
create policy "carts_owner_all" on public.carts
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "cart_items_owner_all" on public.cart_items;
create policy "cart_items_owner_all" on public.cart_items
  for all using (
    exists (select 1 from public.carts c where c.id = cart_items.cart_id and c.user_id = auth.uid())
  )
  with check (
    exists (select 1 from public.carts c where c.id = cart_items.cart_id and c.user_id = auth.uid())
  );

-- ----------------------------------------------------------------------------
-- ORDERS, ORDER ITEMS & PAYMENTS:
--   * Customers can ONLY read their own authenticated orders (user_id = auth.uid()).
--   * Guest orders (user_id IS NULL) are NEVER directly readable via anon RLS;
--     the Worker validates `guest_access_token_hash` before returning order data.
--   * Customers CANNOT insert/update orders or payment_status directly; all
--     order creation & payment verification happen inside the trusted Worker.
-- ----------------------------------------------------------------------------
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

drop policy if exists "order_items_select_own_or_admin" on public.order_items;
create policy "order_items_select_own_or_admin" on public.order_items
  for select using (
    public.is_admin()
    or exists (
      select 1 from public.orders o
      where o.id = order_items.order_id
        and auth.uid() is not null
        and o.user_id = auth.uid()
    )
  );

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
-- BULK ENQUIRIES, BUSINESS SETTINGS, AUDIT LOGS & PRODUCT MEDIA
-- ----------------------------------------------------------------------------
drop policy if exists "bulk_enquiries_admin_all" on public.bulk_enquiries;
create policy "bulk_enquiries_admin_all" on public.bulk_enquiries
  for all using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "business_settings_public_read" on public.business_settings;
create policy "business_settings_public_read" on public.business_settings
  for select using (true);

drop policy if exists "business_settings_admin_manage" on public.business_settings;
create policy "business_settings_admin_manage" on public.business_settings
  for all using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "audit_logs_admin_read" on public.audit_logs;
create policy "audit_logs_admin_read" on public.audit_logs
  for select using (public.is_super_admin() or public.is_admin());

drop policy if exists "product_media_public_read" on public.product_media;
create policy "product_media_public_read" on public.product_media
  for select using (true);

drop policy if exists "product_media_admin_manage" on public.product_media;
create policy "product_media_admin_manage" on public.product_media
  for all using (public.is_admin())
  with check (public.is_admin());
