-- ============================================================================
-- MK TRADERS — MIGRATION 0003: PHASE C ORDER IDEMPOTENCY, COD & ATOMIC ORDER RPC
-- Target: Supabase PostgreSQL 15+
-- Notes:
--   * Adds `idempotency_key` unique constraint on `public.orders` to prevent
--     duplicate order submissions from retries or double-clicks.
--   * Adds `payment_method` column on `public.orders` and extends `payments.provider`
--     check constraint to include `cod`.
--   * Provides `public.create_order_atomic(...)` so `orders` and `order_items`
--     snapshots are created inside a single PostgreSQL transaction.
-- ============================================================================

alter table public.orders
  add column if not exists idempotency_key text,
  add column if not exists payment_method text not null default 'cod',
  add column if not exists payment_label text not null default '';

create unique index if not exists idx_orders_idempotency_key
  on public.orders(idempotency_key)
  where idempotency_key is not null;

-- Allow empty customer_email when domestic guest checks out with mobile number only
alter table public.orders
  alter column customer_email set default '';

-- Extend payments.provider check constraint to include 'cod' safely
do $$
begin
  if exists (
    select 1
    from pg_constraint
    where conname = 'payments_provider_check'
      and conrelid = 'public.payments'::regclass
  ) then
    alter table public.payments drop constraint payments_provider_check;
  end if;

  alter table public.payments
    add constraint payments_provider_check
    check (provider in ('razorpay', 'stripe', 'cashfree', 'bank_transfer', 'cod', 'sandbox'));
end $$;

-- Atomic transactional order + order_items creation with idempotency protection
create or replace function public.create_order_atomic(
  p_order_number text,
  p_idempotency_key text,
  p_user_id uuid,
  p_is_guest boolean,
  p_guest_access_token_hash text,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_company_name text,
  p_gstin text,
  p_delivery_address jsonb,
  p_delivery_instructions text,
  p_currency text,
  p_shipping_method text,
  p_shipping_label text,
  p_payment_method text,
  p_payment_label text,
  p_payment_provider text,
  p_subtotal_inr numeric,
  p_discount_inr numeric,
  p_promo_code text,
  p_shipping_inr numeric,
  p_tax_inr numeric,
  p_total_inr numeric,
  p_payment_status text,
  p_fulfillment_status text,
  p_payload jsonb,
  p_items jsonb
)
returns table (
  order_id uuid,
  order_number text,
  was_duplicate boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing_id uuid;
  v_existing_number text;
  v_new_order_id uuid;
  v_item jsonb;
begin
  if p_idempotency_key is not null and length(trim(p_idempotency_key)) > 0 then
    select o.id, o.order_number
      into v_existing_id, v_existing_number
    from public.orders o
    where o.idempotency_key = p_idempotency_key
    limit 1;

    if v_existing_id is not null then
      return query select v_existing_id, v_existing_number, true;
      return;
    end if;
  end if;

  insert into public.orders (
    order_number,
    idempotency_key,
    user_id,
    is_guest,
    guest_access_token_hash,
    customer_name,
    customer_email,
    customer_phone,
    company_name,
    gstin,
    delivery_address,
    delivery_instructions,
    currency,
    shipping_method,
    shipping_label,
    payment_method,
    payment_label,
    payment_provider,
    subtotal_inr,
    discount_inr,
    promo_code,
    shipping_inr,
    tax_inr,
    total_inr,
    payment_status,
    fulfillment_status,
    payload
  ) values (
    p_order_number,
    nullif(trim(p_idempotency_key), ''),
    p_user_id,
    coalesce(p_is_guest, true),
    p_guest_access_token_hash,
    p_customer_name,
    coalesce(p_customer_email, ''),
    p_customer_phone,
    nullif(trim(coalesce(p_company_name, '')), ''),
    nullif(trim(coalesce(p_gstin, '')), ''),
    coalesce(p_delivery_address, '{}'::jsonb),
    nullif(trim(coalesce(p_delivery_instructions, '')), ''),
    coalesce(p_currency, 'INR'),
    coalesce(p_shipping_method, 'domestic_standard'),
    coalesce(p_shipping_label, ''),
    coalesce(p_payment_method, 'cod'),
    coalesce(p_payment_label, ''),
    coalesce(p_payment_provider, 'cod'),
    p_subtotal_inr,
    coalesce(p_discount_inr, 0),
    nullif(trim(coalesce(p_promo_code, '')), ''),
    p_shipping_inr,
    coalesce(p_tax_inr, 0),
    p_total_inr,
    coalesce(p_payment_status, 'pending'),
    coalesce(p_fulfillment_status, 'pending'),
    p_payload
  )
  returning id into v_new_order_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb))
  loop
    insert into public.order_items (
      order_id,
      product_id,
      variant_id,
      sku_snapshot,
      product_name_snapshot,
      variant_label_snapshot,
      selling_unit_snapshot,
      selected_size,
      selected_color,
      unit_price_inr_snapshot,
      quantity,
      line_total_inr_snapshot
    ) values (
      v_new_order_id,
      nullif(v_item->>'productId', ''),
      nullif(v_item->>'variantId', ''),
      coalesce(v_item->>'sku', ''),
      coalesce(v_item->>'productName', ''),
      coalesce(v_item->>'variantLabel', ''),
      coalesce(v_item->>'sellingUnit', ''),
      nullif(v_item->>'selectedSize', ''),
      nullif(v_item->>'selectedColor', ''),
      (v_item->>'unitPriceINR')::numeric(12, 2),
      greatest(1, (v_item->>'quantity')::integer),
      ((v_item->>'unitPriceINR')::numeric(12, 2) * greatest(1, (v_item->>'quantity')::integer))
    );
  end loop;

  return query select v_new_order_id, p_order_number, false;
end;
$$;
