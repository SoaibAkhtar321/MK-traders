-- ============================================================================
-- MK TRADERS — MIGRATION 0004: PHASE D CUSTOMER ACCOUNTS & BULK ENQUIRIES
-- Target: Supabase PostgreSQL 15+
-- Notes:
--   * Safe & idempotent (`ADD COLUMN IF NOT EXISTS`, `CREATE OR REPLACE`).
--   * Automatically provisions a `profiles` row and default `customer` role
--     in `user_roles` when a new user signs up via Supabase Auth (email or OAuth).
--   * Enhances `bulk_enquiries` with product linkage and packaging fields while
--     ensuring private enquiries are NEVER publicly readable via anon RLS.
--   * Adds atomic `claim_guest_order` function requiring cryptographic
--     `guest_access_token_hash` verification (never email/phone matching).
-- ============================================================================

-- 1. Automatic profile & default customer role provisioning on auth.users insert
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_full_name text;
  v_phone text;
  v_company text;
begin
  v_full_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
    split_part(coalesce(new.email, 'Customer'), '@', 1)
  );
  v_phone := nullif(trim(coalesce(new.raw_user_meta_data ->> 'phone', '')), '');
  v_company := nullif(trim(coalesce(new.raw_user_meta_data ->> 'company_name', '')), '');

  insert into public.profiles (id, full_name, email, phone, company_name, created_at, updated_at)
  values (
    new.id,
    v_full_name,
    coalesce(new.email, ''),
    v_phone,
    v_company,
    now(),
    now()
  )
  on conflict (id) do update
    set email = excluded.email,
        full_name = case
          when coalesce(public.profiles.full_name, '') = '' then excluded.full_name
          else public.profiles.full_name
        end,
        updated_at = now();

  insert into public.user_roles (user_id, role)
  values (new.id, 'customer')
  on conflict (user_id, role) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- 2. Enhance `bulk_enquiries` with explicit product, variant, packaging & optional user linkage
alter table public.bulk_enquiries
  add column if not exists product_slug text,
  add column if not exists category_slug text,
  add column if not exists variant_label text,
  add column if not exists packaging_requirement text,
  add column if not exists user_id uuid references auth.users(id) on delete set null;

create index if not exists idx_bulk_enquiries_product_id on public.bulk_enquiries(product_id);
create index if not exists idx_bulk_enquiries_user_id on public.bulk_enquiries(user_id);

-- Ensure `bulk_enquiries` remains strictly protected (no public SELECT policy)
alter table public.bulk_enquiries enable row level security;

drop policy if exists "bulk_enquiries_select_own" on public.bulk_enquiries;
create policy "bulk_enquiries_select_own" on public.bulk_enquiries
  for select using (
    (auth.uid() is not null and user_id = auth.uid())
    or public.is_admin()
  );

-- 3. Persistent customer cart uniqueness index to prevent duplicate product+variant rows
create unique index if not exists idx_cart_items_unique_line
  on public.cart_items (
    cart_id,
    product_id,
    variant_id,
    coalesce(selected_size, ''),
    coalesce(selected_color, '')
  );

-- 4. Atomic guest order claiming with cryptographic token-hash verification
--    NEVER claims by matching email or phone alone; requires exact SHA-256 hash match.
create or replace function public.claim_guest_order(
  p_order_number text,
  p_token_hash text,
  p_user_id uuid
)
returns table (
  claimed boolean,
  reason text,
  order_payload jsonb
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders%rowtype;
begin
  if p_order_number is null or length(trim(p_order_number)) = 0 then
    return query select false, 'MISSING_ORDER_NUMBER'::text, null::jsonb;
    return;
  end if;

  if p_token_hash is null or length(trim(p_token_hash)) < 32 or p_user_id is null then
    return query select false, 'INVALID_CREDENTIALS'::text, null::jsonb;
    return;
  end if;

  select * into v_order
  from public.orders
  where order_number = trim(p_order_number)
  for update;

  if not found then
    return query select false, 'ORDER_NOT_FOUND'::text, null::jsonb;
    return;
  end if;

  if v_order.user_id is not null and v_order.user_id <> p_user_id then
    return query select false, 'ORDER_ALREADY_CLAIMED'::text, null::jsonb;
    return;
  end if;

  if v_order.guest_access_token_hash is null or v_order.guest_access_token_hash <> p_token_hash then
    return query select false, 'INVALID_ORDER_TOKEN'::text, null::jsonb;
    return;
  end if;

  update public.orders
  set user_id = p_user_id,
      is_guest = false,
      payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object(
        'userId', p_user_id::text,
        'isGuestOrder', false,
        'claimedAt', now()
      ),
      updated_at = now()
  where id = v_order.id
  returning payload into v_order.payload;

  return query select true, 'CLAIMED'::text, v_order.payload;
end;
$$;
