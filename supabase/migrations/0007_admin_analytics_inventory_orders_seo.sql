-- ============================================================================
-- MK TRADERS — MIGRATION 0007: ADMIN ANALYTICS, INVENTORY MOVEMENTS &
-- RESERVATIONS, ORDER TIMELINE/NOTES/REFUNDS, AND PRODUCT/CATEGORY SEO
-- Target: Supabase PostgreSQL 15+
-- Notes:
--   * Idempotent (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`,
--     `CREATE OR REPLACE FUNCTION`).
--   * Never modifies earlier migrations 0001–0006.
--   * All admin operational tables have RLS enabled (`service_role` only).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. PRODUCT & CATEGORY SEO + INVENTORY COLUMNS
-- ----------------------------------------------------------------------------
alter table public.products
  add column if not exists canonical_url text,
  add column if not exists og_image text,
  add column if not exists faq_entries jsonb not null default '[]'::jsonb,
  add column if not exists stock_quantity integer check (stock_quantity is null or stock_quantity >= 0),
  add column if not exists low_stock_threshold integer not null default 10 check (low_stock_threshold >= 0),
  add column if not exists certifications jsonb not null default '[]'::jsonb;

alter table public.categories
  add column if not exists seo_title text,
  add column if not exists seo_description text,
  add column if not exists canonical_url text,
  add column if not exists og_image text,
  add column if not exists faq_entries jsonb not null default '[]'::jsonb;

-- ----------------------------------------------------------------------------
-- 2. STOCK MOVEMENTS & PENDING-PAYMENT RESERVATIONS
-- ----------------------------------------------------------------------------
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  product_id text not null,
  variant_id text,
  sku text,
  delta integer not null,
  previous_qty integer,
  new_qty integer,
  reason text not null,
  reference_id text,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role text not null default 'admin',
  created_at timestamptz not null default now()
);

create index if not exists idx_stock_movements_product_created
  on public.stock_movements(product_id, created_at desc);
create index if not exists idx_stock_movements_created
  on public.stock_movements(created_at desc);

create table if not exists public.stock_reservations (
  id uuid primary key default gen_random_uuid(),
  gateway_order_id text not null,
  order_number text not null,
  product_id text not null,
  variant_id text,
  quantity integer not null check (quantity >= 1),
  status text not null default 'active' check (status in ('active', 'committed', 'released', 'expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_stock_reservations_gateway
  on public.stock_reservations(gateway_order_id);
create index if not exists idx_stock_reservations_active_exp
  on public.stock_reservations(status, expires_at) where status = 'active';

-- ----------------------------------------------------------------------------
-- 3. ORDER TIMELINE EVENTS, INTERNAL NOTES & REFUNDS
-- ----------------------------------------------------------------------------
create table if not exists public.order_events (
  id uuid primary key default gen_random_uuid(),
  order_number text not null,
  event_type text not null,
  title text not null,
  details jsonb not null default '{}'::jsonb,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role text not null default 'system',
  created_at timestamptz not null default now()
);

create index if not exists idx_order_events_order_created
  on public.order_events(order_number, created_at desc);

create table if not exists public.order_notes (
  id uuid primary key default gen_random_uuid(),
  order_number text not null,
  note text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_email text,
  created_at timestamptz not null default now()
);

create index if not exists idx_order_notes_order_created
  on public.order_notes(order_number, created_at desc);

create table if not exists public.order_refunds (
  id uuid primary key default gen_random_uuid(),
  order_number text not null,
  provider text not null,
  gateway_refund_id text,
  amount_inr numeric(12, 2) not null check (amount_inr > 0),
  reason text not null default '',
  status text not null default 'processed' check (status in ('pending', 'processed', 'failed')),
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_order_refunds_order_created
  on public.order_refunds(order_number, created_at desc);

-- ----------------------------------------------------------------------------
-- 4. RLS HARDENING (SERVICE ROLE ONLY FOR OPERATIONAL ADMIN TABLES)
-- ----------------------------------------------------------------------------
alter table public.stock_movements enable row level security;
alter table public.stock_reservations enable row level security;
alter table public.order_events enable row level security;
alter table public.order_notes enable row level security;
alter table public.order_refunds enable row level security;

revoke all on public.stock_movements from anon, authenticated;
revoke all on public.stock_reservations from anon, authenticated;
revoke all on public.order_events from anon, authenticated;
revoke all on public.order_notes from anon, authenticated;
revoke all on public.order_refunds from anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. ATOMIC INVENTORY ADJUSTMENT, RESERVATION & RESTOCK RPCs
-- ----------------------------------------------------------------------------
create or replace function public.adjust_inventory_atomic(
  p_product_id text,
  p_variant_id text default null,
  p_sku text default null,
  p_delta integer default 0,
  p_reason text default 'Manual adjustment',
  p_reference_id text default null,
  p_actor_user_id uuid default null,
  p_actor_role text default 'admin'
)
returns table (
  ok boolean,
  previous_qty integer,
  new_qty integer,
  low_stock_threshold integer,
  crossed_low_stock boolean,
  error_code text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prev integer;
  v_next integer;
  v_threshold integer := 10;
  v_payload jsonb;
begin
  select p.stock_quantity, coalesce(p.low_stock_threshold, 10), p.payload
    into v_prev, v_threshold, v_payload
  from public.products p
  where p.id = p_product_id
  for update;

  if not found then
    return query select false, null::integer, null::integer, 10, false, 'PRODUCT_NOT_FOUND'::text;
    return;
  end if;

  if v_prev is null then
    -- Product has untracked/open stock; only record delta if setting positive or non-negative
    v_prev := 0;
  end if;

  v_next := v_prev + coalesce(p_delta, 0);
  if v_next < 0 then
    return query select false, v_prev, v_prev, v_threshold, false, 'INSUFFICIENT_STOCK'::text;
    return;
  end if;

  update public.products
  set
    stock_quantity = v_next,
    availability = case
      when v_next = 0 then 'out_of_stock'
      when availability = 'out_of_stock' and v_next > 0 then 'in_stock'
      else availability
    end,
    payload = case
      when v_payload is not null then
        jsonb_set(
          jsonb_set(v_payload, '{stockQuantity}', to_jsonb(v_next), true),
          '{availability}',
          to_jsonb(
            case
              when v_next = 0 then 'out_of_stock'
              when availability = 'out_of_stock' and v_next > 0 then 'in_stock'
              else availability
            end
          ),
          true
        )
      else v_payload
    end,
    updated_at = now()
  where id = p_product_id;

  if p_variant_id is not null and length(trim(p_variant_id)) > 0 then
    update public.inventory
    set quantity_available = v_next, updated_at = now()
    where variant_id = p_variant_id;
  end if;

  insert into public.stock_movements (
    product_id, variant_id, sku, delta, previous_qty, new_qty,
    reason, reference_id, actor_user_id, actor_role
  ) values (
    p_product_id, p_variant_id, p_sku, p_delta, v_prev, v_next,
    coalesce(nullif(trim(p_reason), ''), 'Manual adjustment'),
    p_reference_id, p_actor_user_id, coalesce(nullif(trim(p_actor_role), ''), 'admin')
  );

  return query select
    true,
    v_prev,
    v_next,
    v_threshold,
    (v_prev > v_threshold and v_next <= v_threshold),
    null::text;
end;
$$;

create or replace function public.release_expired_stock_reservations()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec record;
  v_count integer := 0;
begin
  for v_rec in
    select id, product_id, variant_id, quantity, order_number
    from public.stock_reservations
    where status = 'active' and expires_at <= now()
    for update skip locked
  loop
    update public.stock_reservations
    set status = 'expired', updated_at = now()
    where id = v_rec.id;

    perform public.adjust_inventory_atomic(
      v_rec.product_id,
      v_rec.variant_id,
      null,
      v_rec.quantity,
      'Payment session expired — stock released',
      v_rec.order_number,
      null,
      'system'
    );
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

create or replace function public.reserve_stock_atomic(
  p_gateway_order_id text,
  p_order_number text,
  p_items jsonb,
  p_ttl_minutes integer default 30
)
returns table (ok boolean, error_code text, error_product_id text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_prod_id text;
  v_var_id text;
  v_qty integer;
  v_stock integer;
  v_exp timestamptz := now() + make_interval(mins => greatest(5, least(180, coalesce(p_ttl_minutes, 30))));
begin
  -- Release any expired reservations first
  perform public.release_expired_stock_reservations();

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    return query select true, null::text, null::text;
    return;
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_prod_id := coalesce(v_item->>'productId', v_item->>'product_id', '');
    v_var_id := coalesce(v_item->>'variantId', v_item->>'variant_id', '');
    v_qty := greatest(1, coalesce((v_item->>'quantity')::integer, 1));

    select p.stock_quantity into v_stock
    from public.products p
    where p.id = v_prod_id
    for update;

    if found and v_stock is not null then
      if v_stock < v_qty then
        return query select false, 'INSUFFICIENT_STOCK'::text, v_prod_id;
        return;
      end if;

      perform public.adjust_inventory_atomic(
        v_prod_id,
        nullif(v_var_id, ''),
        null,
        -v_qty,
        'Stock reserved for pending online payment',
        p_order_number,
        null,
        'system'
      );

      insert into public.stock_reservations (
        gateway_order_id, order_number, product_id, variant_id, quantity, status, expires_at
      ) values (
        p_gateway_order_id, p_order_number, v_prod_id, nullif(v_var_id, ''), v_qty, 'active', v_exp
      );
    end if;
  end loop;

  return query select true, null::text, null::text;
end;
$$;

create or replace function public.commit_stock_reservation(p_gateway_order_id text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  update public.stock_reservations
  set status = 'committed', updated_at = now()
  where gateway_order_id = p_gateway_order_id and status = 'active';

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ----------------------------------------------------------------------------
-- 6. REVENUE & ANALYTICS SQL RPC (Asia/Kolkata, Paid + COD Delivered Only)
-- ----------------------------------------------------------------------------
create or replace function public.get_admin_analytics(
  p_from timestamptz,
  p_to timestamptz,
  p_granularity text default 'day'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_gran text := case when p_granularity in ('day', 'week', 'month') then p_granularity else 'day' end;
  v_span interval := greatest(interval '1 day', p_to - p_from);
  v_prev_from timestamptz := p_from - v_span;
  v_prev_to timestamptz := p_from;

  v_revenue numeric(14, 2) := 0;
  v_orders integer := 0;
  v_aov numeric(14, 2) := 0;
  v_new_customers integer := 0;
  v_refunds_count integer := 0;
  v_refunds_inr numeric(14, 2) := 0;
  v_cod_orders integer := 0;
  v_cod_revenue numeric(14, 2) := 0;
  v_prepaid_orders integer := 0;
  v_prepaid_revenue numeric(14, 2) := 0;

  v_prev_revenue numeric(14, 2) := 0;
  v_prev_orders integer := 0;
  v_prev_aov numeric(14, 2) := 0;
  v_prev_new_customers integer := 0;
  v_prev_refunds_inr numeric(14, 2) := 0;

  v_series jsonb := '[]'::jsonb;
  v_by_category jsonb := '[]'::jsonb;
  v_top_products jsonb := '[]'::jsonb;
  v_by_status jsonb := '[]'::jsonb;
  v_by_payment jsonb := '[]'::jsonb;
  v_low_stock jsonb := '[]'::jsonb;
begin
  -- Current period qualified revenue orders:
  --   * Paid online orders (payment_status = 'paid')
  --   * OR COD delivered orders (payment_provider = 'cod' AND fulfillment_status = 'delivered')
  --   * Excluding cancelled and refunded orders
  select
    coalesce(sum(o.total_inr), 0),
    count(*)::integer,
    count(*) filter (where o.payment_provider = 'cod')::integer,
    coalesce(sum(o.total_inr) filter (where o.payment_provider = 'cod'), 0),
    count(*) filter (where o.payment_provider <> 'cod')::integer,
    coalesce(sum(o.total_inr) filter (where o.payment_provider <> 'cod'), 0)
  into
    v_revenue, v_orders, v_cod_orders, v_cod_revenue, v_prepaid_orders, v_prepaid_revenue
  from public.orders o
  where o.created_at >= p_from
    and o.created_at <= p_to
    and o.fulfillment_status <> 'cancelled'
    and o.payment_status <> 'refunded'
    and (
      o.payment_status = 'paid'
      or (o.payment_provider = 'cod' and o.fulfillment_status = 'delivered')
    );

  if v_orders > 0 then
    v_aov := round(v_revenue / v_orders, 2);
  end if;

  -- Refunds in current period (from order_refunds or orders marked refunded)
  select
    count(*)::integer,
    coalesce(sum(o.total_inr), 0)
  into v_refunds_count, v_refunds_inr
  from public.orders o
  where o.created_at >= p_from
    and o.created_at <= p_to
    and o.payment_status = 'refunded';

  -- New customers in period
  select count(*)::integer into v_new_customers
  from public.profiles pr
  where pr.created_at >= p_from and pr.created_at <= p_to;

  -- Previous period KPIs for period-over-period comparison
  select
    coalesce(sum(o.total_inr), 0),
    count(*)::integer
  into v_prev_revenue, v_prev_orders
  from public.orders o
  where o.created_at >= v_prev_from
    and o.created_at < v_prev_to
    and o.fulfillment_status <> 'cancelled'
    and o.payment_status <> 'refunded'
    and (
      o.payment_status = 'paid'
      or (o.payment_provider = 'cod' and o.fulfillment_status = 'delivered')
    );

  if v_prev_orders > 0 then
    v_prev_aov := round(v_prev_revenue / v_prev_orders, 2);
  end if;

  select count(*)::integer into v_prev_new_customers
  from public.profiles pr
  where pr.created_at >= v_prev_from and pr.created_at < v_prev_to;

  select coalesce(sum(o.total_inr), 0) into v_prev_refunds_inr
  from public.orders o
  where o.created_at >= v_prev_from
    and o.created_at < v_prev_to
    and o.payment_status = 'refunded';

  -- Revenue over time (bucketed in Asia/Kolkata)
  select coalesce(jsonb_agg(row_to_json(t) order by t.bucket_date), '[]'::jsonb)
  into v_series
  from (
    select
      to_char(date_trunc(v_gran, o.created_at at time zone 'Asia/Kolkata'), 'YYYY-MM-DD') as bucket_date,
      coalesce(sum(o.total_inr), 0)::numeric(14, 2) as revenue_inr,
      count(*)::integer as orders_count
    from public.orders o
    where o.created_at >= p_from
      and o.created_at <= p_to
      and o.fulfillment_status <> 'cancelled'
      and o.payment_status <> 'refunded'
      and (
        o.payment_status = 'paid'
        or (o.payment_provider = 'cod' and o.fulfillment_status = 'delivered')
      )
    group by 1
  ) t;

  -- Revenue by category (joining order_items -> products, falling back to payload items)
  select coalesce(jsonb_agg(row_to_json(t) order by t.revenue_inr desc), '[]'::jsonb)
  into v_by_category
  from (
    select
      coalesce(p.category_slug, 'uncategorized') as category_slug,
      coalesce(c.name, initcap(replace(coalesce(p.category_slug, 'other'), '-', ' '))) as category_name,
      coalesce(sum(oi.line_total_inr_snapshot), 0)::numeric(14, 2) as revenue_inr,
      coalesce(sum(oi.quantity), 0)::integer as units_sold
    from public.orders o
    join public.order_items oi on oi.order_id = o.id
    left join public.products p on p.id = oi.product_id
    left join public.categories c on c.slug = p.category_slug
    where o.created_at >= p_from
      and o.created_at <= p_to
      and o.fulfillment_status <> 'cancelled'
      and o.payment_status <> 'refunded'
      and (
        o.payment_status = 'paid'
        or (o.payment_provider = 'cod' and o.fulfillment_status = 'delivered')
      )
    group by 1, 2
  ) t;

  -- Top 10 products by revenue & units
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_top_products
  from (
    select
      coalesce(oi.product_id, oi.sku_snapshot) as product_id,
      oi.product_name_snapshot as product_name,
      coalesce(sum(oi.line_total_inr_snapshot), 0)::numeric(14, 2) as revenue_inr,
      coalesce(sum(oi.quantity), 0)::integer as units_sold
    from public.orders o
    join public.order_items oi on oi.order_id = o.id
    where o.created_at >= p_from
      and o.created_at <= p_to
      and o.fulfillment_status <> 'cancelled'
      and o.payment_status <> 'refunded'
      and (
        o.payment_status = 'paid'
        or (o.payment_provider = 'cod' and o.fulfillment_status = 'delivered')
      )
    group by 1, 2
    order by revenue_inr desc, units_sold desc
    limit 10
  ) t;

  -- Orders by fulfillment status (all orders in range)
  select coalesce(jsonb_agg(row_to_json(t) order by t.count desc), '[]'::jsonb)
  into v_by_status
  from (
    select
      o.fulfillment_status as status,
      count(*)::integer as count,
      coalesce(sum(o.total_inr), 0)::numeric(14, 2) as total_inr
    from public.orders o
    where o.created_at >= p_from and o.created_at <= p_to
    group by 1
  ) t;

  -- Payment method / provider breakdown (qualified orders in range)
  select coalesce(jsonb_agg(row_to_json(t) order by t.revenue_inr desc), '[]'::jsonb)
  into v_by_payment
  from (
    select
      coalesce(nullif(o.payment_provider, ''), 'unknown') as method,
      count(*)::integer as orders_count,
      coalesce(sum(o.total_inr), 0)::numeric(14, 2) as revenue_inr
    from public.orders o
    where o.created_at >= p_from
      and o.created_at <= p_to
      and o.fulfillment_status <> 'cancelled'
      and o.payment_status <> 'refunded'
      and (
        o.payment_status = 'paid'
        or (o.payment_provider = 'cod' and o.fulfillment_status = 'delivered')
      )
    group by 1
  ) t;

  -- Low stock products list
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_low_stock
  from (
    select
      p.id as product_id,
      p.name,
      p.category_slug,
      coalesce(p.stock_quantity, 0) as stock_quantity,
      coalesce(p.low_stock_threshold, 10) as low_stock_threshold,
      p.availability
    from public.products p
    where p.status = 'published'
      and (
        p.availability = 'out_of_stock'
        or (p.stock_quantity is not null and p.stock_quantity <= coalesce(p.low_stock_threshold, 10))
      )
    order by coalesce(p.stock_quantity, 0) asc, p.updated_at desc
    limit 20
  ) t;

  return jsonb_build_object(
    'timezone', 'Asia/Kolkata',
    'granularity', v_gran,
    'from', p_from,
    'to', p_to,
    'kpis', jsonb_build_object(
      'revenueINR', v_revenue,
      'ordersCount', v_orders,
      'aovINR', v_aov,
      'newCustomers', v_new_customers,
      'refundsCount', v_refunds_count,
      'refundsINR', v_refunds_inr,
      'codOrders', v_cod_orders,
      'codRevenueINR', v_cod_revenue,
      'prepaidOrders', v_prepaid_orders,
      'prepaidRevenueINR', v_prepaid_revenue
    ),
    'previousKpis', jsonb_build_object(
      'revenueINR', v_prev_revenue,
      'ordersCount', v_prev_orders,
      'aovINR', v_prev_aov,
      'newCustomers', v_prev_new_customers,
      'refundsINR', v_prev_refunds_inr
    ),
    'series', v_series,
    'byCategory', v_by_category,
    'topProducts', v_top_products,
    'byStatus', v_by_status,
    'byPaymentMethod', v_by_payment,
    'lowStock', v_low_stock
  );
end;
$$;

revoke all on function public.adjust_inventory_atomic(text, text, text, integer, text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.release_expired_stock_reservations() from public, anon, authenticated;
revoke all on function public.reserve_stock_atomic(text, text, jsonb, integer) from public, anon, authenticated;
revoke all on function public.commit_stock_reservation(text) from public, anon, authenticated;
revoke all on function public.get_admin_analytics(timestamptz, timestamptz, text) from public, anon, authenticated;

grant execute on function public.adjust_inventory_atomic(text, text, text, integer, text, text, uuid, text) to service_role;
grant execute on function public.release_expired_stock_reservations() to service_role;
grant execute on function public.reserve_stock_atomic(text, text, jsonb, integer) to service_role;
grant execute on function public.commit_stock_reservation(text) to service_role;
grant execute on function public.get_admin_analytics(timestamptz, timestamptz, text) to service_role;
