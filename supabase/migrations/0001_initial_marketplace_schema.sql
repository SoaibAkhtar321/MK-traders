-- ============================================================================
-- MK TRADERS — MIGRATION 0001: INITIAL RELATIONAL MARKETPLACE SCHEMA
-- Target: Supabase PostgreSQL 15+
-- Notes:
--   * Money columns use exact `numeric(12,2)` (INR) and integer subunits (paise)
--     — never floating-point arithmetic.
--   * `order_items` stores immutable historical price/title/variant snapshots so
--     future product edits never alter historical orders.
--   * Guest orders are supported without a Supabase Auth user via a hashed
--     cryptographically random `guest_access_token_hash`.
--   * Safe & idempotent (`CREATE TABLE IF NOT EXISTS`, `DO $$ ... END $$`).
-- ============================================================================

create extension if not exists "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. USER PROFILES & ROLES (RBAC)
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text not null,
  phone text,
  company_name text,
  gstin text,
  account_type text not null default 'retail' check (account_type in ('retail', 'business')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('customer', 'admin', 'super_admin')),
  assigned_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, role)
);

create index if not exists idx_user_roles_user_id on public.user_roles(user_id);

create table if not exists public.addresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null default 'Home',
  recipient_name text not null,
  phone text not null,
  house_building text not null,
  street_area text not null default '',
  landmark text,
  city text not null,
  state text not null,
  postal_code text not null,
  country_code text not null default 'IN',
  country_name text not null default 'India',
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_addresses_user_id on public.addresses(user_id);

-- ----------------------------------------------------------------------------
-- 2. CATEGORIES, PRODUCTS, IMAGES, VARIANTS & INVENTORY
-- ----------------------------------------------------------------------------
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  short_name text not null,
  tagline text not null default '',
  description text not null default '',
  subcategories text[] not null default '{}',
  image_url text,
  image_r2_key text,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_categories_active_sort on public.categories(is_active, sort_order);

create table if not exists public.products (
  id text primary key,
  slug text unique not null,
  category_id uuid references public.categories(id) on delete restrict,
  category_slug text not null,
  subcategory text,
  name text not null,
  short_subtitle text not null default '',
  description text not null default '',
  highlights jsonb not null default '[]'::jsonb,
  specifications jsonb not null default '[]'::jsonb,
  packaging_info jsonb not null default '{}'::jsonb,
  shipping_info jsonb not null default '{}'::jsonb,
  sizes text[] not null default '{}',
  colors jsonb not null default '[]'::jsonb,
  status text not null default 'published' check (status in ('draft', 'published', 'archived')),
  availability text not null default 'in_stock' check (availability in ('in_stock', 'bulk_enquiry', 'out_of_stock')),
  enable_buy_now boolean not null default true,
  enable_bulk_enquiry boolean not null default true,
  is_featured boolean not null default false,
  is_new_arrival boolean not null default false,
  seo_title text,
  seo_description text,
  payload jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_products_category_status on public.products(category_slug, status);
create index if not exists idx_products_search_name on public.products using gin (to_tsvector('english', coalesce(name, '') || ' ' || coalesce(description, '')));

create table if not exists public.product_images (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references public.products(id) on delete cascade,
  object_key text unique,
  public_url text not null,
  alt_text text not null default '',
  caption text not null default '',
  sort_order integer not null default 0,
  is_primary boolean not null default false,
  content_type text,
  size_bytes integer,
  created_at timestamptz not null default now()
);

create index if not exists idx_product_images_product_sort on public.product_images(product_id, sort_order);

create table if not exists public.product_variants (
  id text primary key,
  product_id text not null references public.products(id) on delete cascade,
  sku text unique not null,
  label text not null,
  selling_unit text not null,
  weight_or_size text not null default '',
  price_inr numeric(12, 2) not null check (price_inr > 0),
  compare_at_price_inr numeric(12, 2) check (compare_at_price_inr is null or compare_at_price_inr > 0),
  min_order_qty integer not null default 1 check (min_order_qty >= 1),
  volume_discounts jsonb not null default '[]'::jsonb,
  is_bulk_pack boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_product_variants_product_id on public.product_variants(product_id);

create table if not exists public.inventory (
  variant_id text primary key references public.product_variants(id) on delete cascade,
  quantity_available integer not null default 0 check (quantity_available >= 0),
  low_stock_threshold integer not null default 10 check (low_stock_threshold >= 0),
  track_inventory boolean not null default true,
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- 3. PERSISTENT CUSTOMER CARTS
-- ----------------------------------------------------------------------------
create table if not exists public.carts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete cascade,
  session_key text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.cart_items (
  id uuid primary key default gen_random_uuid(),
  cart_id uuid not null references public.carts(id) on delete cascade,
  product_id text not null references public.products(id) on delete cascade,
  variant_id text not null references public.product_variants(id) on delete cascade,
  selected_size text,
  selected_color text,
  quantity integer not null check (quantity >= 1 and quantity <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_cart_items_cart_id on public.cart_items(cart_id);

-- ----------------------------------------------------------------------------
-- 4. ORDERS, HISTORICAL ORDER ITEMS & PAYMENTS (GUEST + REGISTERED)
-- ----------------------------------------------------------------------------
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text unique not null,
  user_id uuid references auth.users(id) on delete set null,
  is_guest boolean not null default true,
  guest_access_token_hash text,
  customer_name text not null,
  customer_email text not null,
  customer_phone text not null,
  company_name text,
  gstin text,
  delivery_address jsonb not null,
  delivery_instructions text,
  currency text not null default 'INR',
  shipping_method text not null default 'domestic_standard',
  shipping_label text not null default '',
  subtotal_inr numeric(12, 2) not null check (subtotal_inr >= 0),
  discount_inr numeric(12, 2) not null default 0 check (discount_inr >= 0),
  promo_code text,
  shipping_inr numeric(12, 2),
  tax_inr numeric(12, 2) not null default 0 check (tax_inr >= 0),
  total_inr numeric(12, 2) not null check (total_inr >= 0),
  payment_status text not null default 'pending' check (payment_status in ('pending', 'paid', 'sandbox_paid', 'failed', 'refunded')),
  fulfillment_status text not null default 'pending' check (fulfillment_status in ('pending', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled')),
  payment_provider text not null default 'sandbox',
  courier_name text,
  tracking_number text,
  fulfillment_notes text,
  payload jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_orders_user_id on public.orders(user_id);
create index if not exists idx_orders_created_at on public.orders(created_at desc);
create index if not exists idx_orders_status on public.orders(fulfillment_status, payment_status);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id text references public.products(id) on delete set null,
  variant_id text,
  sku_snapshot text not null,
  product_name_snapshot text not null,
  variant_label_snapshot text not null,
  selling_unit_snapshot text not null,
  selected_size text,
  selected_color text,
  unit_price_inr_snapshot numeric(12, 2) not null check (unit_price_inr_snapshot >= 0),
  quantity integer not null check (quantity >= 1),
  line_total_inr_snapshot numeric(12, 2) not null check (line_total_inr_snapshot >= 0),
  created_at timestamptz not null default now()
);

create index if not exists idx_order_items_order_id on public.order_items(order_id);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  provider text not null check (provider in ('razorpay', 'stripe', 'cashfree', 'bank_transfer', 'sandbox')),
  gateway_order_id text,
  gateway_payment_id text,
  webhook_event_id text unique,
  amount_subunits integer not null check (amount_subunits >= 0),
  currency text not null default 'INR',
  status text not null default 'created' check (status in ('created', 'authorized', 'captured', 'failed', 'refunded')),
  verified_at timestamptz,
  raw_meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_payments_order_id on public.payments(order_id);
create index if not exists idx_payments_gateway_order_id on public.payments(gateway_order_id);

-- ----------------------------------------------------------------------------
-- 5. BULK ENQUIRIES, BANNERS, BUSINESS SETTINGS & AUDIT LOGS
-- ----------------------------------------------------------------------------
create table if not exists public.bulk_enquiries (
  id uuid primary key default gen_random_uuid(),
  reference_id text unique not null,
  product_id text references public.products(id) on delete set null,
  product_name text,
  enquiry_type text not null default 'wholesale' check (enquiry_type in ('general', 'wholesale', 'international')),
  customer_name text not null,
  phone text not null default '',
  email text not null default '',
  company text,
  requested_quantity text,
  message text not null default '',
  status text not null default 'new' check (status in ('new', 'contacted', 'quoted', 'closed')),
  admin_notes text,
  payload jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_bulk_enquiries_status on public.bulk_enquiries(status, created_at desc);

create table if not exists public.banners (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  subtitle text not null default '',
  cta_label text not null default 'Shop Now',
  cta_url text not null default '/shop',
  image_url text not null,
  image_r2_key text,
  placement text not null default 'homepage_hero',
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.business_settings (
  id text primary key default 'default',
  brand_name text not null default 'MK Traders',
  phone_number text not null default '',
  whatsapp_number text not null default '',
  sales_email text not null default '',
  export_email text not null default '',
  address text not null default '',
  business_hours text not null default '',
  social_links jsonb not null default '{}'::jsonb,
  shipping_config jsonb not null default '{}'::jsonb,
  tax_config jsonb not null default '{}'::jsonb,
  currency_default text not null default 'INR',
  policy_links jsonb not null default '{}'::jsonb,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role text not null,
  action text not null,
  entity_type text not null,
  entity_id text not null,
  changes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_logs_entity on public.audit_logs(entity_type, entity_id, created_at desc);

-- Compatibility metadata table used by Worker R2 uploads
create table if not exists public.product_media (
  id bigserial primary key,
  object_key text unique not null,
  public_url text not null,
  folder text not null,
  product_id text,
  content_type text not null,
  size_bytes integer not null,
  original_name text,
  created_at timestamptz not null default now()
);
