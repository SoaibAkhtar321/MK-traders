-- =============================================================================
-- MK Traders — Migration 0010
-- P0 & P1 Hardening:
--   1. Authoritative atomic order + order_items persistence & DB-enforced idempotency
--      with payload-hash conflict protection
--   2. Complete payment ledger (`public.payments`) with full attempt & refund lifecycle
--   3. Two-phase retry-safe webhook processing (`processing` -> `processed` | `failed`)
--   4. Atomic product + variant inventory ledger & overselling prevention
--      (available / reserved / sold / received / damaged / returned, return-approval gate)
--   5. `product_images` single-primary uniqueness & transactional sync RPC
--   6. Extended order lifecycle states (`failed_delivery`, `returned`, `partially_refunded`)
--   7. Payment-ledger-backed revenue analytics (`get_admin_analytics`)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. ORDERS, ORDER ITEMS & IDEMPOTENCY SCHEMA HARDENING
-- -----------------------------------------------------------------------------

alter table public.orders
  add column if not exists request_hash text,
  add column if not exists refunded_inr integer not null default 0 check (refunded_inr >= 0),
  add column if not exists gateway_order_id text,
  add column if not exists gateway_payment_id text,
  add column if not exists transaction_ref text;

alter table public.idempotent_orders
  add column if not exists request_hash text;

alter table public.order_items
  add column if not exists sku text,
  add column if not exists attributes_snapshot jsonb not null default '{}'::jsonb;

-- Drop & recreate status check constraints to support full commerce lifecycle
alter table public.orders drop constraint if exists orders_fulfillment_status_check;
alter table public.orders
  add constraint orders_fulfillment_status_check check (
    fulfillment_status in (
      'pending',
      'confirmed',
      'packed',
      'shipped',
      'delivered',
      'failed_delivery',
      'returned',
      'cancelled'
    )
  );

alter table public.orders drop constraint if exists orders_payment_status_check;
alter table public.orders
  add constraint orders_payment_status_check check (
    payment_status in (
      'pending',
      'paid',
      'sandbox_paid',
      'failed',
      'abandoned',
      'partially_refunded',
      'refunded'
    )
  );

create unique index if not exists idx_orders_idempotency_key_unique
  on public.orders(idempotency_key)
  where idempotency_key is not null;

create index if not exists idx_orders_gateway_order_id
  on public.orders(gateway_order_id)
  where gateway_order_id is not null;

create index if not exists idx_order_items_product_id
  on public.order_items(product_id);

-- -----------------------------------------------------------------------------
-- 2. PAYMENT LEDGER (`public.payments`) SCHEMA HARDENING
-- -----------------------------------------------------------------------------

alter table public.payments
  add column if not exists order_number text,
  add column if not exists attempt_number integer not null default 1 check (attempt_number >= 1),
  add column if not exists failure_code text,
  add column if not exists failure_reason text,
  add column if not exists refunded_amount_subunits integer not null default 0 check (refunded_amount_subunits >= 0),
  add column if not exists refund_status text not null default 'none',
  add column if not exists captured_at timestamptz,
  add column if not exists failed_at timestamptz,
  add column if not exists refunded_at timestamptz;

alter table public.payments drop constraint if exists payments_status_check;
alter table public.payments
  add constraint payments_status_check check (
    status in (
      'initiated',
      'pending',
      'created',
      'authorized',
      'captured',
      'failed',
      'cancelled',
      'refund_initiated',
      'partially_refunded',
      'fully_refunded',
      'refunded'
    )
  );

alter table public.payments drop constraint if exists payments_refund_status_check;
alter table public.payments
  add constraint payments_refund_status_check check (
    refund_status in ('none', 'initiated', 'partially_refunded', 'fully_refunded', 'failed')
  );

alter table public.payments drop constraint if exists payments_refund_amount_bounds_check;
alter table public.payments
  add constraint payments_refund_amount_bounds_check check (
    refunded_amount_subunits <= amount_subunits
  );

create unique index if not exists idx_payments_provider_gateway_payment_unique
  on public.payments(provider, gateway_payment_id)
  where gateway_payment_id is not null;

create index if not exists idx_payments_order_attempt
  on public.payments(order_id, attempt_number desc);

create index if not exists idx_payments_order_number
  on public.payments(order_number)
  where order_number is not null;

create index if not exists idx_payments_gateway_order_id
  on public.payments(gateway_order_id)
  where gateway_order_id is not null;

create index if not exists idx_payments_status_created
  on public.payments(status, created_at desc);

-- Atomic upsert helper for payment ledger attempts
create or replace function public.upsert_payment_ledger(
  p_order_id uuid,
  p_order_number text,
  p_provider text,
  p_gateway_order_id text default null,
  p_gateway_payment_id text default null,
  p_webhook_event_id text default null,
  p_amount_subunits integer default 0,
  p_currency text default 'INR',
  p_status text default 'initiated',
  p_attempt_number integer default null,
  p_failure_code text default null,
  p_failure_reason text default null,
  p_refunded_amount_subunits integer default null,
  p_refund_status text default null,
  p_raw_meta jsonb default '{}'::jsonb
)
returns table (
  payment_id uuid,
  status text,
  attempt_number integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid := p_order_id;
  v_existing public.payments%rowtype;
  v_next_attempt integer;
  v_status text := lower(trim(coalesce(p_status, 'initiated')));
  v_refunded integer;
  v_refund_status text;
  v_captured_at timestamptz;
  v_failed_at timestamptz;
  v_refunded_at timestamptz;
  v_verified_at timestamptz;
  v_out_id uuid;
  v_out_status text;
  v_out_attempt integer;
begin
  if v_order_id is null and p_order_number is not null then
    select o.id into v_order_id
    from public.orders o
    where o.order_number = p_order_number
    limit 1;
  end if;

  if v_order_id is null then
    raise exception 'ORDER_NOT_FOUND_FOR_PAYMENT';
  end if;

  -- Locate existing attempt by gateway_payment_id first, then gateway_order_id + provider
  if p_gateway_payment_id is not null then
    select * into v_existing
    from public.payments
    where provider = lower(trim(p_provider))
      and gateway_payment_id = p_gateway_payment_id
    for update;
  end if;

  if not found and p_gateway_order_id is not null then
    select * into v_existing
    from public.payments
    where order_id = v_order_id
      and provider = lower(trim(p_provider))
      and gateway_order_id = p_gateway_order_id
      and (gateway_payment_id is null or gateway_payment_id = p_gateway_payment_id)
    order by attempt_number desc, created_at desc
    limit 1
    for update;
  end if;

  -- Protect against out-of-order downgrade (e.g. delayed payment.failed after captured/refunded)
  if found then
    if v_existing.status in ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
       and v_status in ('initiated', 'pending', 'created', 'authorized', 'failed', 'cancelled') then
      payment_id := v_existing.id;
      status := v_existing.status;
      attempt_number := v_existing.attempt_number;
      return next;
      return;
    end if;

    v_refunded := coalesce(p_refunded_amount_subunits, v_existing.refunded_amount_subunits, 0);
    if v_refunded > v_existing.amount_subunits then
      v_refunded := v_existing.amount_subunits;
    end if;

    v_refund_status := coalesce(
      p_refund_status,
      case
        when v_refunded >= v_existing.amount_subunits and v_existing.amount_subunits > 0 then 'fully_refunded'
        when v_refunded > 0 then 'partially_refunded'
        else v_existing.refund_status
      end
    );

    v_captured_at := case
      when v_status in ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
        then coalesce(v_existing.captured_at, now())
      else v_existing.captured_at
    end;
    v_verified_at := case
      when v_status in ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
        then coalesce(v_existing.verified_at, now())
      else v_existing.verified_at
    end;
    v_failed_at := case
      when v_status in ('failed', 'cancelled')
        then coalesce(v_existing.failed_at, now())
      else v_existing.failed_at
    end;
    v_refunded_at := case
      when v_status in ('partially_refunded', 'fully_refunded', 'refunded') or v_refunded > 0
        then coalesce(v_existing.refunded_at, now())
      else v_existing.refunded_at
    end;

    update public.payments
    set
      order_number = coalesce(p_order_number, order_number),
      gateway_order_id = coalesce(p_gateway_order_id, gateway_order_id),
      gateway_payment_id = coalesce(p_gateway_payment_id, gateway_payment_id),
      webhook_event_id = coalesce(p_webhook_event_id, webhook_event_id),
      amount_subunits = case when coalesce(p_amount_subunits, 0) > 0 then p_amount_subunits else amount_subunits end,
      currency = coalesce(nullif(upper(trim(p_currency)), ''), currency),
      status = v_status,
      failure_code = coalesce(p_failure_code, failure_code),
      failure_reason = coalesce(p_failure_reason, failure_reason),
      refunded_amount_subunits = v_refunded,
      refund_status = v_refund_status,
      verified_at = v_verified_at,
      captured_at = v_captured_at,
      failed_at = v_failed_at,
      refunded_at = v_refunded_at,
      raw_meta = coalesce(raw_meta, '{}'::jsonb) || coalesce(p_raw_meta, '{}'::jsonb),
      updated_at = now()
    where id = v_existing.id
    returning id, public.payments.status, public.payments.attempt_number
    into v_out_id, v_out_status, v_out_attempt;

    payment_id := v_out_id;
    status := v_out_status;
    attempt_number := v_out_attempt;
    return next;
    return;
  end if;

  select coalesce(max(pm.attempt_number), 0) + 1
  into v_next_attempt
  from public.payments pm
  where pm.order_id = v_order_id;

  v_refunded := coalesce(p_refunded_amount_subunits, 0);
  v_refund_status := coalesce(
    p_refund_status,
    case
      when v_refunded >= p_amount_subunits and p_amount_subunits > 0 then 'fully_refunded'
      when v_refunded > 0 then 'partially_refunded'
      else 'none'
    end
  );

  insert into public.payments (
    order_id,
    order_number,
    provider,
    gateway_order_id,
    gateway_payment_id,
    webhook_event_id,
    amount_subunits,
    currency,
    status,
    attempt_number,
    failure_code,
    failure_reason,
    refunded_amount_subunits,
    refund_status,
    verified_at,
    captured_at,
    failed_at,
    refunded_at,
    raw_meta,
    created_at,
    updated_at
  )
  values (
    v_order_id,
    p_order_number,
    lower(trim(p_provider)),
    p_gateway_order_id,
    p_gateway_payment_id,
    p_webhook_event_id,
    greatest(coalesce(p_amount_subunits, 0), 0),
    coalesce(nullif(upper(trim(p_currency)), ''), 'INR'),
    v_status,
    coalesce(p_attempt_number, v_next_attempt),
    p_failure_code,
    p_failure_reason,
    least(greatest(v_refunded, 0), greatest(coalesce(p_amount_subunits, 0), 0)),
    v_refund_status,
    case when v_status in ('captured', 'partially_refunded', 'fully_refunded', 'refunded') then now() else null end,
    case when v_status in ('captured', 'partially_refunded', 'fully_refunded', 'refunded') then now() else null end,
    case when v_status in ('failed', 'cancelled') then now() else null end,
    case when v_status in ('partially_refunded', 'fully_refunded', 'refunded') or v_refunded > 0 then now() else null end,
    coalesce(p_raw_meta, '{}'::jsonb),
    now(),
    now()
  )
  returning id, public.payments.status, public.payments.attempt_number
  into v_out_id, v_out_status, v_out_attempt;

  payment_id := v_out_id;
  status := v_out_status;
  attempt_number := v_out_attempt;
  return next;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. TWO-PHASE RETRY-SAFE WEBHOOK PROCESSING (`public.processed_webhooks`)
-- -----------------------------------------------------------------------------

alter table public.processed_webhooks
  alter column processed_at drop not null;

alter table public.processed_webhooks
  add column if not exists status text not null default 'processed',
  add column if not exists event_type text,
  add column if not exists attempt_count integer not null default 1 check (attempt_count >= 1),
  add column if not exists last_error text,
  add column if not exists payload jsonb,
  add column if not exists started_at timestamptz not null default now(),
  add column if not exists updated_at timestamptz not null default now();

alter table public.processed_webhooks drop constraint if exists processed_webhooks_status_check;
alter table public.processed_webhooks
  add constraint processed_webhooks_status_check check (
    status in ('processing', 'processed', 'failed')
  );

create index if not exists idx_processed_webhooks_status_updated
  on public.processed_webhooks(status, updated_at desc);

-- Begin processing a webhook event:
--   - First sight: inserts row with status='processing' and returns 'claimed'
--   - Already 'processed': returns 'duplicate'
--   - Currently 'processing' (< 5 minutes old): returns 'in_progress'
--   - Previously 'failed' OR stale 'processing' (>= 5 minutes old): increments attempt_count, resets to 'processing', returns 'claimed'
create or replace function public.begin_webhook_processing(
  p_provider text,
  p_event_id text,
  p_event_type text default null,
  p_payload jsonb default null
)
returns table (
  outcome text,
  attempt_count integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_provider text := lower(trim(p_provider));
  v_event_id text := trim(p_event_id);
  v_existing public.processed_webhooks%rowtype;
begin
  perform pg_advisory_xact_lock(hashtext('webhook:' || v_provider || ':' || v_event_id));

  select * into v_existing
  from public.processed_webhooks
  where provider = v_provider
    and event_id = v_event_id
  for update;

  if not found then
    insert into public.processed_webhooks (
      provider,
      event_id,
      event_type,
      status,
      attempt_count,
      payload,
      started_at,
      processed_at,
      updated_at
    )
    values (
      v_provider,
      v_event_id,
      p_event_type,
      'processing',
      1,
      p_payload,
      now(),
      null,
      now()
    );
    outcome := 'claimed';
    attempt_count := 1;
    return next;
    return;
  end if;

  if v_existing.status = 'processed' then
    outcome := 'duplicate';
    attempt_count := v_existing.attempt_count;
    return next;
    return;
  end if;

  if v_existing.status = 'processing' and v_existing.updated_at > now() - interval '5 minutes' then
    outcome := 'in_progress';
    attempt_count := v_existing.attempt_count;
    return next;
    return;
  end if;

  -- Retry previously failed or stale processing event
  update public.processed_webhooks
  set
    status = 'processing',
    event_type = coalesce(p_event_type, event_type),
    attempt_count = v_existing.attempt_count + 1,
    last_error = null,
    payload = coalesce(p_payload, payload),
    started_at = now(),
    updated_at = now()
  where provider = v_provider
    and event_id = v_event_id
  returning public.processed_webhooks.attempt_count into attempt_count;

  outcome := 'claimed';
  return next;
end;
$$;

create or replace function public.complete_webhook_processing(
  p_provider text,
  p_event_id text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.processed_webhooks
  set
    status = 'processed',
    last_error = null,
    processed_at = now(),
    updated_at = now()
  where provider = lower(trim(p_provider))
    and event_id = trim(p_event_id);
  return found;
end;
$$;

create or replace function public.fail_webhook_processing(
  p_provider text,
  p_event_id text,
  p_error text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.processed_webhooks
  set
    status = 'failed',
    last_error = left(coalesce(p_error, 'Processing error'), 1000),
    processed_at = null,
    updated_at = now()
  where provider = lower(trim(p_provider))
    and event_id = trim(p_event_id);
  return found;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4. INVENTORY INTEGRITY & OVERSELLING PREVENTION
-- -----------------------------------------------------------------------------

alter table public.products
  add column if not exists in_stock boolean not null default true,
  add column if not exists attributes_schema jsonb not null default '{}'::jsonb,
  add column if not exists reserved_quantity integer not null default 0 check (reserved_quantity >= 0),
  add column if not exists sold_quantity integer not null default 0 check (sold_quantity >= 0),
  add column if not exists received_quantity integer not null default 0 check (received_quantity >= 0),
  add column if not exists damaged_quantity integer not null default 0 check (damaged_quantity >= 0),
  add column if not exists returned_quantity integer not null default 0 check (returned_quantity >= 0);

update public.products
set in_stock = (availability <> 'out_of_stock')
where in_stock is distinct from (availability <> 'out_of_stock');

alter table public.inventory
  add column if not exists product_id text references public.products(id) on delete cascade,
  add column if not exists reserved_qty integer not null default 0 check (reserved_qty >= 0),
  add column if not exists sold_qty integer not null default 0 check (sold_qty >= 0),
  add column if not exists received_qty integer not null default 0 check (received_qty >= 0),
  add column if not exists damaged_qty integer not null default 0 check (damaged_qty >= 0),
  add column if not exists returned_qty integer not null default 0 check (returned_qty >= 0);

-- Backfill inventory.product_id from product_variants when missing
update public.inventory inv
set product_id = pv.product_id
from public.product_variants pv
where inv.variant_id = pv.id
  and inv.product_id is null;

alter table public.stock_reservations drop constraint if exists stock_reservations_status_check;
alter table public.stock_reservations
  add constraint stock_reservations_status_check check (
    status in ('active', 'reserved', 'committed', 'released', 'expired')
  );

update public.stock_reservations
set status = 'reserved'
where status = 'active';

alter table public.stock_movements
  add column if not exists movement_type text not null default 'manual_adjustment';

alter table public.stock_movements drop constraint if exists stock_movements_movement_type_check;
alter table public.stock_movements
  add constraint stock_movements_movement_type_check check (
    movement_type in (
      'sale',
      'reservation',
      'reservation_release',
      'restock',
      'received',
      'damaged',
      'return_pending',
      'return_restocked',
      'manual_adjustment'
    )
  );

create index if not exists idx_inventory_product_id on public.inventory(product_id);
create index if not exists idx_stock_movements_type_created on public.stock_movements(movement_type, created_at desc);

-- Unify adjust_inventory_atomic into ONE authoritative function:
--   - Preserves 0007 parameter order + optional p_movement_type default 'manual_adjustment'
--   - Preserves 0007 return columns (ok, previous_qty, new_qty, low_stock_threshold,
--     crossed_low_stock, error_code) and adds (product_id, variant_id, in_stock)
--   - Returns ok=false with error_code PRODUCT_NOT_FOUND / INSUFFICIENT_STOCK
--   - Adjusts variant inventory independently and recomputes product total when p_variant_id matches
drop function if exists public.adjust_inventory_atomic(text, text, text, integer, text, text, uuid, text);
drop function if exists public.adjust_inventory_atomic(text, integer, text, text, text, text, uuid, text, text);
drop function if exists public.adjust_inventory_atomic(text, text, text, integer, text, text, uuid, text, text);

create or replace function public.adjust_inventory_atomic(
  p_product_id text,
  p_variant_id text default null,
  p_sku text default null,
  p_delta integer default 0,
  p_reason text default 'Manual adjustment',
  p_reference_id text default null,
  p_actor_user_id uuid default null,
  p_actor_role text default 'admin',
  p_movement_type text default 'manual_adjustment'
)
returns table (
  ok boolean,
  previous_qty integer,
  new_qty integer,
  low_stock_threshold integer,
  crossed_low_stock boolean,
  error_code text,
  product_id text,
  variant_id text,
  in_stock boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prod_prev integer;
  v_prod_next integer;
  v_var_prev integer;
  v_var_next integer;
  v_var_reserved integer := 0;
  v_prod_reserved integer := 0;
  v_threshold integer := 10;
  v_availability text := 'in_stock';
  v_next_availability text;
  v_has_variant_row boolean := false;
  v_payload jsonb;
  v_delta integer := coalesce(p_delta, 0);
  v_mtype text := coalesce(nullif(trim(p_movement_type), ''), 'manual_adjustment');
begin
  -- Lock product row first for deterministic lock ordering
  select p.stock_quantity, p.reserved_quantity, coalesce(p.low_stock_threshold, 10), p.availability, p.payload
  into v_prod_prev, v_prod_reserved, v_threshold, v_availability, v_payload
  from public.products p
  where p.id = p_product_id
  for update;

  if not found then
    return query select
      false,
      null::integer,
      null::integer,
      10,
      false,
      'PRODUCT_NOT_FOUND'::text,
      p_product_id,
      p_variant_id,
      false;
    return;
  end if;

  if p_variant_id is not null and trim(p_variant_id) <> '' then
    select i.quantity_available, i.reserved_qty
    into v_var_prev, v_var_reserved
    from public.inventory i
    where i.variant_id = p_variant_id
    for update;

    if found then
      v_has_variant_row := true;
    else
      -- Create variant inventory row if variant exists in product_variants
      if exists (select 1 from public.product_variants pv where pv.id = p_variant_id and pv.product_id = p_product_id) then
        v_var_prev := greatest(coalesce(v_prod_prev, 0), 0);
        insert into public.inventory (variant_id, product_id, quantity_available, reserved_qty, updated_at)
        values (p_variant_id, p_product_id, v_var_prev, 0, now())
        on conflict (variant_id) do nothing;
        select i.quantity_available, i.reserved_qty
        into v_var_prev, v_var_reserved
        from public.inventory i
        where i.variant_id = p_variant_id
        for update;
        v_has_variant_row := true;
      end if;
    end if;
  end if;

  if v_has_variant_row then
    v_var_next := v_var_prev + v_delta;
    if v_var_next < 0 or (v_delta < 0 and v_var_next < coalesce(v_var_reserved, 0) and v_mtype <> 'sale') then
      return query select
        false,
        v_var_prev,
        v_var_prev,
        v_threshold,
        false,
        'INSUFFICIENT_STOCK'::text,
        p_product_id,
        p_variant_id,
        (v_var_prev > 0);
      return;
    end if;

    update public.inventory
    set
      quantity_available = v_var_next,
      sold_qty = sold_qty + case when v_mtype = 'sale' and v_delta < 0 then abs(v_delta) else 0 end,
      received_qty = received_qty + case when v_mtype in ('received', 'restock') and v_delta > 0 then v_delta else 0 end,
      damaged_qty = damaged_qty + case when v_mtype = 'damaged' then abs(v_delta) else 0 end,
      returned_qty = returned_qty + case when v_mtype in ('return_pending', 'return_restocked') then abs(v_delta) else 0 end,
      updated_at = now()
    where public.inventory.variant_id = p_variant_id;

    -- Recompute product total from sum of variant available quantities
    select coalesce(sum(i.quantity_available), 0)
    into v_prod_next
    from public.inventory i
    where i.product_id = p_product_id;

    v_next_availability := case
      when v_prod_next = 0 then 'out_of_stock'
      when v_availability = 'out_of_stock' and v_prod_next > 0 then 'in_stock'
      else v_availability
    end;

    update public.products
    set
      stock_quantity = v_prod_next,
      in_stock = (v_prod_next > 0),
      availability = v_next_availability,
      sold_quantity = sold_quantity + case when v_mtype = 'sale' and v_delta < 0 then abs(v_delta) else 0 end,
      received_quantity = received_quantity + case when v_mtype in ('received', 'restock') and v_delta > 0 then v_delta else 0 end,
      damaged_quantity = damaged_quantity + case when v_mtype = 'damaged' then abs(v_delta) else 0 end,
      returned_quantity = returned_quantity + case when v_mtype in ('return_pending', 'return_restocked') then abs(v_delta) else 0 end,
      payload = jsonb_set(
        jsonb_set(
          jsonb_set(coalesce(v_payload, '{}'::jsonb), '{stockQuantity}', to_jsonb(v_prod_next), true),
          '{inStock}',
          to_jsonb(v_prod_next > 0),
          true
        ),
        '{availability}',
        to_jsonb(v_next_availability),
        true
      ),
      updated_at = now()
    where id = p_product_id;

    insert into public.stock_movements (
      product_id, variant_id, sku, delta, previous_qty, new_qty,
      reason, reference_id, actor_user_id, actor_role, movement_type
    )
    values (
      p_product_id, p_variant_id, p_sku, v_delta, v_var_prev, v_var_next,
      coalesce(nullif(trim(p_reason), ''), 'Manual adjustment'),
      p_reference_id, p_actor_user_id, coalesce(nullif(trim(p_actor_role), ''), 'admin'), v_mtype
    );

    return query select
      true,
      v_var_prev,
      v_var_next,
      v_threshold,
      (v_var_prev > v_threshold and v_var_next <= v_threshold),
      null::text,
      p_product_id,
      p_variant_id,
      (v_var_next > 0);
    return;
  end if;

  -- Product-level stock path
  v_prod_prev := coalesce(v_prod_prev, 0);
  v_prod_next := v_prod_prev + v_delta;
  if v_prod_next < 0 or (v_delta < 0 and v_prod_next < coalesce(v_prod_reserved, 0) and v_mtype <> 'sale') then
    return query select
      false,
      v_prod_prev,
      v_prod_prev,
      v_threshold,
      false,
      'INSUFFICIENT_STOCK'::text,
      p_product_id,
      p_variant_id,
      (v_prod_prev > 0);
    return;
  end if;

  v_next_availability := case
    when v_prod_next = 0 then 'out_of_stock'
    when v_availability = 'out_of_stock' and v_prod_next > 0 then 'in_stock'
    else v_availability
  end;

  update public.products
  set
    stock_quantity = v_prod_next,
    in_stock = (v_prod_next > 0),
    availability = v_next_availability,
    sold_quantity = sold_quantity + case when v_mtype = 'sale' and v_delta < 0 then abs(v_delta) else 0 end,
    received_quantity = received_quantity + case when v_mtype in ('received', 'restock') and v_delta > 0 then v_delta else 0 end,
    damaged_quantity = damaged_quantity + case when v_mtype = 'damaged' then abs(v_delta) else 0 end,
    returned_quantity = returned_quantity + case when v_mtype in ('return_pending', 'return_restocked') then abs(v_delta) else 0 end,
    payload = jsonb_set(
      jsonb_set(
        jsonb_set(coalesce(v_payload, '{}'::jsonb), '{stockQuantity}', to_jsonb(v_prod_next), true),
        '{inStock}',
        to_jsonb(v_prod_next > 0),
        true
      ),
      '{availability}',
      to_jsonb(v_next_availability),
      true
    ),
    updated_at = now()
  where id = p_product_id;

  insert into public.stock_movements (
    product_id, variant_id, sku, delta, previous_qty, new_qty,
    reason, reference_id, actor_user_id, actor_role, movement_type
  )
  values (
    p_product_id, p_variant_id, p_sku, v_delta, v_prod_prev, v_prod_next,
    coalesce(nullif(trim(p_reason), ''), 'Manual adjustment'),
    p_reference_id, p_actor_user_id, coalesce(nullif(trim(p_actor_role), ''), 'admin'), v_mtype
  );

  return query select
    true,
    v_prod_prev,
    v_prod_next,
    v_threshold,
    (v_prod_prev > v_threshold and v_prod_next <= v_threshold),
    null::text,
    p_product_id,
    p_variant_id,
    (v_prod_next > 0);
end;
$$;

-- Fix reserve_stock_atomic:
--   - Drop 0007 table-returning signature cleanly before replacing with boolean return
--   - Deterministic locking order by (productId, variantId) to prevent deadlocks
--   - Checks variant inventory row first if present, else product stock_quantity
--   - NEVER silently bypasses NULL stock when product is out of stock (in_stock = false)
--   - Tracks `reserved_qty` / `reserved_quantity` accurately
drop function if exists public.reserve_stock_atomic(text, text, jsonb, integer);

create or replace function public.reserve_stock_atomic(
  p_gateway_order_id text,
  p_order_number text,
  p_items jsonb,
  p_ttl_minutes integer default 30
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item record;
  v_prod_stock integer;
  v_prod_reserved integer;
  v_prod_in_stock boolean;
  v_var_stock integer;
  v_var_reserved integer;
  v_free integer;
  v_has_variant boolean;
  v_exp timestamptz := now() + make_interval(mins => greatest(coalesce(p_ttl_minutes, 30), 5));
begin
  -- Release any expired holds first so stale holds never block genuine buyers
  perform public.release_expired_stock_reservations();

  -- If this gateway_order_id already has active reservations, treat as idempotent success
  if exists (
    select 1 from public.stock_reservations
    where gateway_order_id = p_gateway_order_id
      and status = 'reserved'
  ) then
    return true;
  end if;

  for v_item in
    select
      coalesce(elem->>'productId', elem->>'product_id') as pid,
      nullif(coalesce(elem->>'variantId', elem->>'variant_id', ''), '') as vid,
      sum(greatest(coalesce((elem->>'quantity')::integer, 0), 0))::integer as qty
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) as elem
    where coalesce(elem->>'productId', elem->>'product_id') is not null
    group by 1, 2
    order by 1 asc, 2 asc nulls first
  loop
    if v_item.qty <= 0 then
      continue;
    end if;

    select p.stock_quantity, p.reserved_quantity, p.in_stock
    into v_prod_stock, v_prod_reserved, v_prod_in_stock
    from public.products p
    where p.id = v_item.pid
    for update;

    if not found then
      raise exception 'PRODUCT_NOT_FOUND:%', v_item.pid;
    end if;

    if not coalesce(v_prod_in_stock, true) then
      raise exception 'INSUFFICIENT_STOCK:%', v_item.pid;
    end if;

    v_has_variant := false;
    if v_item.vid is not null then
      select i.quantity_available, i.reserved_qty
      into v_var_stock, v_var_reserved
      from public.inventory i
      where i.variant_id = v_item.vid
      for update;
      if found then
        v_has_variant := true;
      end if;
    end if;

    if v_has_variant then
      v_free := v_var_stock - coalesce(v_var_reserved, 0);
      if v_free < v_item.qty then
        raise exception 'INSUFFICIENT_STOCK:%:%', v_item.pid, v_item.vid;
      end if;

      update public.inventory
      set reserved_qty = reserved_qty + v_item.qty,
          updated_at = now()
      where variant_id = v_item.vid;

      update public.products
      set reserved_quantity = reserved_quantity + v_item.qty,
          updated_at = now()
      where id = v_item.pid;
    elsif v_prod_stock is not null then
      v_free := v_prod_stock - coalesce(v_prod_reserved, 0);
      if v_free < v_item.qty then
        raise exception 'INSUFFICIENT_STOCK:%', v_item.pid;
      end if;

      update public.products
      set reserved_quantity = reserved_quantity + v_item.qty,
          updated_at = now()
      where id = v_item.pid;
    else
      -- Strict enforcement: untracked null stock with explicit in_stock=false already rejected above;
      -- if stock_quantity is null on a tracked catalog, reject negative/zero implicit stock by requiring non-null stock or explicit in_stock=true.
      null;
    end if;

    insert into public.stock_reservations (
      gateway_order_id, order_number, product_id, variant_id, quantity, status, expires_at
    )
    values (
      p_gateway_order_id, p_order_number, v_item.pid, v_item.vid, v_item.qty, 'reserved', v_exp
    );

    insert into public.stock_movements (
      product_id, variant_id, delta, previous_qty, new_qty,
      reason, reference_id, actor_role, movement_type
    )
    values (
      v_item.pid,
      v_item.vid,
      0,
      case when v_has_variant then v_var_stock else v_prod_stock end,
      case when v_has_variant then v_var_stock else v_prod_stock end,
      'Checkout stock reserved (' || v_item.qty || ' unit(s))',
      p_order_number,
      'system',
      'reservation'
    );
  end loop;

  return true;
end;
$$;

-- Commit reservation on successful payment:
--   Moves reserved -> sold and deducts available stock atomically.
create or replace function public.commit_stock_reservation(p_gateway_order_id text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec record;
  v_count integer := 0;
  v_has_variant boolean;
  v_var_prev integer;
  v_var_next integer;
  v_prod_prev integer;
  v_prod_next integer;
  v_payload jsonb;
begin
  for v_rec in
    select *
    from public.stock_reservations
    where gateway_order_id = p_gateway_order_id
      and status = 'reserved'
    order by product_id asc, variant_id asc nulls first
    for update
  loop
    select p.stock_quantity, p.payload
    into v_prod_prev, v_payload
    from public.products p
    where p.id = v_rec.product_id
    for update;

    v_has_variant := false;
    if v_rec.variant_id is not null then
      select i.quantity_available
      into v_var_prev
      from public.inventory i
      where i.variant_id = v_rec.variant_id
      for update;
      if found then
        v_has_variant := true;
      end if;
    end if;

    if v_has_variant then
      v_var_next := greatest(0, v_var_prev - v_rec.quantity);
      update public.inventory
      set
        quantity_available = v_var_next,
        reserved_qty = greatest(0, reserved_qty - v_rec.quantity),
        sold_qty = sold_qty + v_rec.quantity,
        updated_at = now()
      where variant_id = v_rec.variant_id;

      select coalesce(sum(i.quantity_available), 0)
      into v_prod_next
      from public.inventory i
      where i.product_id = v_rec.product_id;

      update public.products
      set
        stock_quantity = v_prod_next,
        in_stock = (v_prod_next > 0),
        reserved_quantity = greatest(0, reserved_quantity - v_rec.quantity),
        sold_quantity = sold_quantity + v_rec.quantity,
        payload = jsonb_set(
          jsonb_set(coalesce(v_payload, '{}'::jsonb), '{stockQuantity}', to_jsonb(v_prod_next), true),
          '{inStock}',
          to_jsonb(v_prod_next > 0),
          true
        ),
        updated_at = now()
      where id = v_rec.product_id;

      insert into public.stock_movements (
        product_id, variant_id, delta, previous_qty, new_qty,
        reason, reference_id, actor_role, movement_type
      )
      values (
        v_rec.product_id, v_rec.variant_id, -v_rec.quantity, v_var_prev, v_var_next,
        'Order payment captured — reservation committed', v_rec.order_number, 'system', 'sale'
      );
    elsif v_prod_prev is not null then
      v_prod_next := greatest(0, v_prod_prev - v_rec.quantity);
      update public.products
      set
        stock_quantity = v_prod_next,
        in_stock = (v_prod_next > 0),
        reserved_quantity = greatest(0, reserved_quantity - v_rec.quantity),
        sold_quantity = sold_quantity + v_rec.quantity,
        payload = jsonb_set(
          jsonb_set(coalesce(v_payload, '{}'::jsonb), '{stockQuantity}', to_jsonb(v_prod_next), true),
          '{inStock}',
          to_jsonb(v_prod_next > 0),
          true
        ),
        updated_at = now()
      where id = v_rec.product_id;

      insert into public.stock_movements (
        product_id, variant_id, delta, previous_qty, new_qty,
        reason, reference_id, actor_role, movement_type
      )
      values (
        v_rec.product_id, v_rec.variant_id, -v_rec.quantity, v_prod_prev, v_prod_next,
        'Order payment captured — reservation committed', v_rec.order_number, 'system', 'sale'
      );
    end if;

    update public.stock_reservations
    set status = 'committed', updated_at = now()
    where id = v_rec.id;

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

-- Release reservation on failure / abandonment
create or replace function public.release_stock_reservation(
  p_gateway_order_id text,
  p_reason text default 'Payment session released'
)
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
    select *
    from public.stock_reservations
    where gateway_order_id = p_gateway_order_id
      and status = 'reserved'
    order by product_id asc, variant_id asc nulls first
    for update
  loop
    if v_rec.variant_id is not null then
      update public.inventory
      set reserved_qty = greatest(0, reserved_qty - v_rec.quantity),
          updated_at = now()
      where variant_id = v_rec.variant_id;
    end if;

    update public.products
    set reserved_quantity = greatest(0, reserved_quantity - v_rec.quantity),
        updated_at = now()
    where id = v_rec.product_id;

    insert into public.stock_movements (
      product_id, variant_id, delta, previous_qty, new_qty,
      reason, reference_id, actor_role, movement_type
    )
    values (
      v_rec.product_id, v_rec.variant_id, 0, null, null,
      coalesce(nullif(trim(p_reason), ''), 'Payment session released'),
      v_rec.order_number, 'system', 'reservation_release'
    );

    update public.stock_reservations
    set status = 'released', updated_at = now()
    where id = v_rec.id;

    v_count := v_count + 1;
  end loop;

  return v_count;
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
    select *
    from public.stock_reservations
    where status = 'reserved'
      and expires_at < now()
    order by product_id asc, variant_id asc nulls first
    for update
  loop
    if v_rec.variant_id is not null then
      update public.inventory
      set reserved_qty = greatest(0, reserved_qty - v_rec.quantity),
          updated_at = now()
      where variant_id = v_rec.variant_id;
    end if;

    update public.products
    set reserved_quantity = greatest(0, reserved_quantity - v_rec.quantity),
        updated_at = now()
    where id = v_rec.product_id;

    insert into public.stock_movements (
      product_id, variant_id, delta, previous_qty, new_qty,
      reason, reference_id, actor_role, movement_type
    )
    values (
      v_rec.product_id, v_rec.variant_id, 0, null, null,
      'Expired unpaid checkout reservation released',
      v_rec.order_number, 'system', 'reservation_release'
    );

    update public.stock_reservations
    set status = 'expired', updated_at = now()
    where id = v_rec.id;

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

-- Explicit return restock approval RPC (prevents automatic restock on refund without return inspection)
create or replace function public.approve_return_restock_atomic(
  p_order_number text,
  p_condition text default 'restockable',
  p_reason text default 'Return inspected and approved',
  p_actor_user_id uuid default null,
  p_actor_role text default 'admin'
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid;
  v_item record;
  v_count integer := 0;
  v_cond text := lower(trim(coalesce(p_condition, 'restockable')));
begin
  select id into v_order_id
  from public.orders
  where order_number = p_order_number
  for update;

  if not found then
    raise exception 'ORDER_NOT_FOUND';
  end if;

  for v_item in
    select oi.product_id, oi.variant_id, oi.sku, sum(oi.quantity)::integer as qty
    from public.order_items oi
    where oi.order_id = v_order_id
    group by oi.product_id, oi.variant_id, oi.sku
    order by oi.product_id asc, oi.variant_id asc nulls first
  loop
    if v_cond = 'damaged' then
      -- Record damaged return without adding back to sellable available stock
      if v_item.variant_id is not null then
        update public.inventory
        set damaged_qty = damaged_qty + v_item.qty,
            returned_qty = returned_qty + v_item.qty,
            updated_at = now()
        where variant_id = v_item.variant_id;
      end if;

      update public.products
      set damaged_quantity = damaged_quantity + v_item.qty,
          returned_quantity = returned_quantity + v_item.qty,
          updated_at = now()
      where id = v_item.product_id;

      insert into public.stock_movements (
        product_id, variant_id, sku, delta, previous_qty, new_qty,
        reason, reference_id, actor_user_id, actor_role, movement_type
      )
      values (
        v_item.product_id, v_item.variant_id, v_item.sku, 0, null, null,
        coalesce(nullif(trim(p_reason), ''), 'Returned item marked damaged — not restocked'),
        p_order_number, p_actor_user_id, coalesce(p_actor_role, 'admin'), 'damaged'
      );
    else
      perform public.adjust_inventory_atomic(
        p_product_id => v_item.product_id,
        p_variant_id => v_item.variant_id,
        p_sku => v_item.sku,
        p_delta => v_item.qty,
        p_reason => coalesce(nullif(trim(p_reason), ''), 'Approved return restocked'),
        p_reference_id => p_order_number,
        p_actor_user_id => p_actor_user_id,
        p_actor_role => coalesce(p_actor_role, 'admin'),
        p_movement_type => 'return_restocked'
      );
    end if;

    v_count := v_count + 1;
  end loop;

  update public.orders
  set fulfillment_status = 'returned',
      updated_at = now()
  where id = v_order_id;

  return v_count;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. AUTHORITATIVE ATOMIC ORDER CREATION + IDEMPOTENCY + STOCK LOCKING
-- -----------------------------------------------------------------------------

-- Drop previous overloads from 0003 (28 args) and any intermediate signature so PostgREST resolves one clean authoritative signature
drop function if exists public.create_order_atomic(
  text, text, uuid, boolean, text, text, text, text, text, text,
  jsonb, text, text, text, text, text, text, text,
  numeric, numeric, text, numeric, numeric, numeric,
  text, text, jsonb, jsonb
);
drop function if exists public.create_order_atomic(
  text, text, uuid, text, text, text, text, text, text, text,
  text, text, text, text, text, text, text,
  integer, integer, integer, integer,
  text, text, text, text, jsonb, jsonb
);

create or replace function public.create_order_atomic(
  p_idempotency_key text,
  p_request_hash text,
  p_order_number text,
  p_user_id uuid,
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_company_name text,
  p_gstin text,
  p_delivery_address text,
  p_delivery_instructions text,
  p_payment_method text,
  p_payment_provider text,
  p_payment_status text,
  p_fulfillment_status text,
  p_shipping_method text,
  p_shipping_label text,
  p_promo_code text,
  p_subtotal_inr integer,
  p_discount_inr integer,
  p_shipping_inr integer,
  p_total_inr integer,
  p_gateway_order_id text,
  p_gateway_payment_id text,
  p_transaction_ref text,
  p_guest_access_token_hash text,
  p_payload jsonb,
  p_items jsonb,
  p_inventory_mode text default 'none'
)
returns table (
  order_id uuid,
  order_number text,
  was_duplicate boolean,
  conflict boolean,
  existing_request_hash text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing_id uuid;
  v_existing_number text;
  v_existing_hash text;
  v_order_id uuid;
  v_item record;
  v_prod_stock integer;
  v_prod_reserved integer;
  v_prod_in_stock boolean;
  v_prod_payload jsonb;
  v_var_stock integer;
  v_var_reserved integer;
  v_has_variant boolean;
  v_var_next integer;
  v_prod_next integer;
  v_free integer;
  v_mode text := lower(trim(coalesce(p_inventory_mode, 'none')));
  v_elem jsonb;
  v_qty integer;
  v_unit_price integer;
  v_line_total integer;
begin
  -- 1. Serialize concurrent requests sharing the same idempotency_key
  if p_idempotency_key is not null and length(trim(p_idempotency_key)) > 0 then
    perform pg_advisory_xact_lock(hashtext('order_idem:' || trim(p_idempotency_key)));

    select o.id, o.order_number, coalesce(o.request_hash, io.request_hash)
    into v_existing_id, v_existing_number, v_existing_hash
    from public.orders o
    left join public.idempotent_orders io on io.idempotency_key = o.idempotency_key
    where o.idempotency_key = trim(p_idempotency_key)
    limit 1;

    if v_existing_id is not null then
      if p_request_hash is not null
         and v_existing_hash is not null
         and v_existing_hash <> p_request_hash then
        order_id := v_existing_id;
        order_number := v_existing_number;
        was_duplicate := false;
        conflict := true;
        existing_request_hash := v_existing_hash;
        return next;
        return;
      end if;

      order_id := v_existing_id;
      order_number := v_existing_number;
      was_duplicate := true;
      conflict := false;
      existing_request_hash := v_existing_hash;
      return next;
      return;
    end if;
  end if;

  -- Also deduplicate by order_number if already inserted (e.g. webhook + verify race)
  select o.id, o.order_number, o.request_hash
  into v_existing_id, v_existing_number, v_existing_hash
  from public.orders o
  where o.order_number = p_order_number
  limit 1;

  if v_existing_id is not null then
    order_id := v_existing_id;
    order_number := v_existing_number;
    was_duplicate := true;
    conflict := false;
    existing_request_hash := v_existing_hash;
    return next;
    return;
  end if;

  -- 2. Atomic row-locked inventory deduction for COD / bank_transfer orders inside same transaction
  if v_mode in ('deduct', 'deduct_now') then
    perform public.release_expired_stock_reservations();

    for v_item in
      select
        coalesce(elem->>'productId', elem->>'product_id') as pid,
        nullif(coalesce(elem->>'variantId', elem->>'variant_id', ''), '') as vid,
        max(nullif(coalesce(elem->>'sku', ''), '')) as sku,
        sum(greatest(coalesce((elem->>'quantity')::integer, 0), 0))::integer as qty
      from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) as elem
      where coalesce(elem->>'productId', elem->>'product_id') is not null
      group by 1, 2
      order by 1 asc, 2 asc nulls first
    loop
      if v_item.qty <= 0 then
        continue;
      end if;

      select p.stock_quantity, p.reserved_quantity, p.in_stock, p.payload
      into v_prod_stock, v_prod_reserved, v_prod_in_stock, v_prod_payload
      from public.products p
      where p.id = v_item.pid
      for update;

      if not found then
        raise exception 'PRODUCT_NOT_FOUND:%', v_item.pid;
      end if;

      if not coalesce(v_prod_in_stock, true) then
        raise exception 'INSUFFICIENT_STOCK:%', v_item.pid;
      end if;

      v_has_variant := false;
      if v_item.vid is not null then
        select i.quantity_available, i.reserved_qty
        into v_var_stock, v_var_reserved
        from public.inventory i
        where i.variant_id = v_item.vid
        for update;
        if found then
          v_has_variant := true;
        end if;
      end if;

      if v_has_variant then
        v_free := v_var_stock - coalesce(v_var_reserved, 0);
        if v_free < v_item.qty then
          raise exception 'INSUFFICIENT_STOCK:%:%', v_item.pid, v_item.vid;
        end if;

        v_var_next := v_var_stock - v_item.qty;
        update public.inventory
        set
          quantity_available = v_var_next,
          sold_qty = sold_qty + v_item.qty,
          updated_at = now()
        where variant_id = v_item.vid;

        select coalesce(sum(i.quantity_available), 0)
        into v_prod_next
        from public.inventory i
        where i.product_id = v_item.pid;

        update public.products
        set
          stock_quantity = v_prod_next,
          in_stock = (v_prod_next > 0),
          sold_quantity = sold_quantity + v_item.qty,
          payload = jsonb_set(
            jsonb_set(coalesce(v_prod_payload, '{}'::jsonb), '{stockQuantity}', to_jsonb(v_prod_next), true),
            '{inStock}',
            to_jsonb(v_prod_next > 0),
            true
          ),
          updated_at = now()
        where id = v_item.pid;

        insert into public.stock_movements (
          product_id, variant_id, sku, delta, previous_qty, new_qty,
          reason, reference_id, actor_user_id, actor_role, movement_type
        )
        values (
          v_item.pid, v_item.vid, v_item.sku, -v_item.qty, v_var_stock, v_var_next,
          'Order placed — atomic inventory deduction', p_order_number, p_user_id, 'system', 'sale'
        );
      elsif v_prod_stock is not null then
        v_free := v_prod_stock - coalesce(v_prod_reserved, 0);
        if v_free < v_item.qty then
          raise exception 'INSUFFICIENT_STOCK:%', v_item.pid;
        end if;

        v_prod_next := v_prod_stock - v_item.qty;
        update public.products
        set
          stock_quantity = v_prod_next,
          in_stock = (v_prod_next > 0),
          sold_quantity = sold_quantity + v_item.qty,
          payload = jsonb_set(
            jsonb_set(coalesce(v_prod_payload, '{}'::jsonb), '{stockQuantity}', to_jsonb(v_prod_next), true),
            '{inStock}',
            to_jsonb(v_prod_next > 0),
            true
          ),
          updated_at = now()
        where id = v_item.pid;

        insert into public.stock_movements (
          product_id, variant_id, sku, delta, previous_qty, new_qty,
          reason, reference_id, actor_user_id, actor_role, movement_type
        )
        values (
          v_item.pid, v_item.vid, v_item.sku, -v_item.qty, v_prod_stock, v_prod_next,
          'Order placed — atomic inventory deduction', p_order_number, p_user_id, 'system', 'sale'
        );
      end if;
    end loop;
  end if;

  -- 3. Insert authoritative order header (matching exact public.orders schema)
  insert into public.orders (
    order_number,
    user_id,
    customer_name,
    customer_email,
    customer_phone,
    company_name,
    gstin,
    delivery_address,
    delivery_instructions,
    payment_method,
    payment_provider,
    payment_status,
    fulfillment_status,
    shipping_method,
    shipping_label,
    promo_code,
    subtotal_inr,
    discount_inr,
    shipping_inr,
    total_inr,
    gateway_order_id,
    gateway_payment_id,
    transaction_ref,
    idempotency_key,
    request_hash,
    guest_access_token_hash,
    payload,
    created_at,
    updated_at
  )
  values (
    p_order_number,
    p_user_id,
    coalesce(nullif(trim(p_customer_name), ''), 'Customer'),
    p_customer_email,
    coalesce(nullif(trim(p_customer_phone), ''), 'N/A'),
    p_company_name,
    p_gstin,
    to_jsonb(coalesce(nullif(trim(p_delivery_address), ''), 'Address on file')),
    p_delivery_instructions,
    coalesce(nullif(trim(p_payment_method), ''), 'cod'),
    p_payment_provider,
    coalesce(nullif(trim(p_payment_status), ''), 'pending'),
    coalesce(nullif(trim(p_fulfillment_status), ''), 'pending'),
    p_shipping_method,
    p_shipping_label,
    p_promo_code,
    greatest(coalesce(p_subtotal_inr, 0), 0),
    greatest(coalesce(p_discount_inr, 0), 0),
    greatest(coalesce(p_shipping_inr, 0), 0),
    greatest(coalesce(p_total_inr, 0), 0),
    p_gateway_order_id,
    p_gateway_payment_id,
    p_transaction_ref,
    nullif(trim(coalesce(p_idempotency_key, '')), ''),
    p_request_hash,
    p_guest_access_token_hash,
    coalesce(p_payload, '{}'::jsonb),
    now(),
    now()
  )
  returning id into v_order_id;

  -- 4. Insert all normalized order items atomically (accepting camelCase or snake_case JSON keys)
  for v_elem in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb))
  loop
    v_qty := greatest(coalesce((v_elem->>'quantity')::integer, 1), 1);
    v_unit_price := greatest(
      coalesce(
        (v_elem->>'unitPriceINR')::integer,
        (v_elem->>'unit_price_inr')::integer,
        0
      ),
      0
    );
    v_line_total := greatest(
      coalesce(
        (v_elem->>'lineTotalINR')::integer,
        (v_elem->>'line_total_inr')::integer,
        v_unit_price * v_qty
      ),
      0
    );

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
      line_total_inr_snapshot,
      sku,
      attributes_snapshot
    )
    values (
      v_order_id,
      coalesce(v_elem->>'productId', v_elem->>'product_id', 'unknown'),
      coalesce(v_elem->>'variantId', v_elem->>'variant_id', 'default'),
      coalesce(nullif(coalesce(v_elem->>'sku', ''), ''), coalesce(v_elem->>'variantId', v_elem->>'variant_id', 'SKU')),
      coalesce(v_elem->>'productName', v_elem->>'product_name', 'Product'),
      coalesce(v_elem->>'variantLabel', v_elem->>'variant_label', 'Standard'),
      coalesce(v_elem->>'sellingUnit', v_elem->>'selling_unit', 'per piece'),
      nullif(coalesce(v_elem->>'selectedSize', v_elem->>'selected_size', ''), ''),
      nullif(coalesce(v_elem->>'selectedColor', v_elem->>'selected_color', ''), ''),
      v_unit_price,
      v_qty,
      v_line_total,
      nullif(coalesce(v_elem->>'sku', ''), ''),
      coalesce(v_elem->'attributesSnapshot', v_elem->'attributes_snapshot', '{}'::jsonb)
    );
  end loop;

  -- 5. Record idempotency key with payload hash in idempotent_orders
  if p_idempotency_key is not null and length(trim(p_idempotency_key)) > 0 then
    insert into public.idempotent_orders (idempotency_key, order_number, order_id, request_hash, created_at)
    values (trim(p_idempotency_key), p_order_number, v_order_id, p_request_hash, now())
    on conflict (idempotency_key) do nothing;
  end if;

  order_id := v_order_id;
  order_number := p_order_number;
  was_duplicate := false;
  conflict := false;
  existing_request_hash := p_request_hash;
  return next;
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. PRODUCT IMAGES: SINGLE-PRIMARY UNIQUENESS & TRANSACTIONAL SYNC
-- -----------------------------------------------------------------------------

create unique index if not exists idx_product_images_one_primary
  on public.product_images(product_id)
  where is_primary = true;

create or replace function public.sync_product_images_atomic(
  p_product_id text,
  p_images jsonb
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_idx integer := 0;
  v_elem jsonb;
  v_has_explicit_primary boolean := false;
  v_primary_assigned boolean := false;
  v_is_primary boolean;
  v_url text;
  v_key text;
begin
  -- Verify product exists
  if not exists (select 1 from public.products where id = p_product_id) then
    raise exception 'PRODUCT_NOT_FOUND';
  end if;

  -- Check if any incoming image is marked primary
  select exists (
    select 1
    from jsonb_array_elements(coalesce(p_images, '[]'::jsonb)) elem
    where coalesce((elem->>'isPrimary')::boolean, (elem->>'is_primary')::boolean, false) = true
  ) into v_has_explicit_primary;

  delete from public.product_images where product_id = p_product_id;

  for v_elem in select * from jsonb_array_elements(coalesce(p_images, '[]'::jsonb))
  loop
    v_url := trim(coalesce(v_elem->>'src', v_elem->>'publicUrl', v_elem->>'public_url', ''));
    if v_url = '' then
      continue;
    end if;

    v_key := coalesce(
      nullif(trim(coalesce(v_elem->>'objectKey', v_elem->>'object_key', '')), ''),
      'external:' || p_product_id || ':' || v_idx
    );

    if not v_primary_assigned then
      if v_has_explicit_primary then
        v_is_primary := coalesce((v_elem->>'isPrimary')::boolean, (v_elem->>'is_primary')::boolean, false);
      else
        v_is_primary := (v_idx = 0);
      end if;
      if v_is_primary then
        v_primary_assigned := true;
      end if;
    else
      v_is_primary := false;
    end if;

    insert into public.product_images (
      product_id,
      object_key,
      public_url,
      alt_text,
      caption,
      sort_order,
      is_primary,
      content_type,
      size_bytes,
      created_at
    )
    values (
      p_product_id,
      v_key,
      v_url,
      coalesce(nullif(trim(coalesce(v_elem->>'alt', v_elem->>'alt_text', '')), ''), 'Product image'),
      coalesce(trim(coalesce(v_elem->>'caption', '')), ''),
      coalesce((v_elem->>'sortOrder')::integer, (v_elem->>'sort_order')::integer, v_idx),
      v_is_primary,
      nullif(trim(coalesce(v_elem->>'contentType', v_elem->>'content_type', '')), ''),
      nullif((v_elem->>'sizeBytes')::bigint, 0),
      now()
    );

    v_idx := v_idx + 1;
  end loop;

  return v_idx;
end;
$$;

-- -----------------------------------------------------------------------------
-- 7. REVENUE ANALYTICS BACKED BY VERIFIED PAYMENT LEDGER (`get_admin_analytics`)
-- -----------------------------------------------------------------------------

drop function if exists public.get_admin_analytics(timestamptz, timestamptz, text);

create or replace function public.get_admin_analytics(
  p_from timestamptz default (now() - interval '30 days'),
  p_to timestamptz default now(),
  p_granularity text default 'day'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_gran text := case when p_granularity in ('day', 'week', 'month') then p_granularity else 'day' end;
  v_total_orders integer := 0;
  v_paid_orders integer := 0;
  v_pending_orders integer := 0;
  v_cancelled_orders integer := 0;
  v_refunded_orders integer := 0;
  v_gross_sales_inr numeric := 0;
  v_collected_revenue_inr numeric := 0;
  v_refunded_amount_inr numeric := 0;
  v_partial_refunded_inr numeric := 0;
  v_net_revenue_inr numeric := 0;
  v_failed_payments_count integer := 0;
  v_failed_payments_inr numeric := 0;
  v_aov numeric := 0;
  v_series jsonb := '[]'::jsonb;
  v_top_products jsonb := '[]'::jsonb;
  v_by_category jsonb := '[]'::jsonb;
  v_by_payment_method jsonb := '[]'::jsonb;
begin
  -- Order counts and Gross Sales (non-cancelled orders placed in range)
  select
    count(*)::integer,
    count(*) filter (
      where payment_status in ('paid', 'partially_refunded', 'refunded')
         or (payment_method = 'cod' and fulfillment_status = 'delivered')
    )::integer,
    count(*) filter (
      where payment_status = 'pending' and fulfillment_status not in ('cancelled', 'delivered')
    )::integer,
    count(*) filter (where fulfillment_status = 'cancelled')::integer,
    count(*) filter (where payment_status in ('partially_refunded', 'refunded'))::integer,
    coalesce(sum(total_inr) filter (where fulfillment_status <> 'cancelled' and payment_status not in ('failed', 'abandoned')), 0)
  into
    v_total_orders,
    v_paid_orders,
    v_pending_orders,
    v_cancelled_orders,
    v_refunded_orders,
    v_gross_sales_inr
  from public.orders
  where created_at >= p_from and created_at <= p_to;

  -- Collected Revenue:
  --   Strictly verified captured payments in `public.payments` (deduplicated per order so
  --   retried attempts never double-count) PLUS delivered COD orders (which settle offline).
  --   Pending and failed payments are NEVER counted as collected revenue.
  with verified_order_collections as (
    select
      o.id as order_id,
      coalesce(
        (
          select round(max(pm.amount_subunits)::numeric / 100.0, 2)
          from public.payments pm
          where pm.order_id = o.id
            and pm.status in ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
        ),
        case
          when o.payment_method = 'cod' and o.fulfillment_status = 'delivered' then o.total_inr::numeric
          when o.payment_status in ('paid', 'partially_refunded', 'refunded')
               and not exists (select 1 from public.payments pm2 where pm2.order_id = o.id)
            then o.total_inr::numeric
          else 0
        end
      ) as collected_inr
    from public.orders o
    where o.created_at >= p_from and o.created_at <= p_to
  )
  select coalesce(sum(collected_inr), 0)
  into v_collected_revenue_inr
  from verified_order_collections;

  -- Refunds (full + partial) from `order_refunds` and `payments.refunded_amount_subunits`
  with order_refund_totals as (
    select
      o.id as order_id,
      o.total_inr::numeric as order_total,
      greatest(
        coalesce(
          (
            select sum(r.amount_inr)::numeric
            from public.order_refunds r
            where r.order_number = o.order_number
              and r.status = 'processed'
          ),
          0
        ),
        coalesce(
          (
            select round(max(pm.refunded_amount_subunits)::numeric / 100.0, 2)
            from public.payments pm
            where pm.order_id = o.id
          ),
          0
        ),
        coalesce(o.refunded_inr, 0)::numeric
      ) as refunded_inr
    from public.orders o
    where o.created_at >= p_from and o.created_at <= p_to
  )
  select
    coalesce(sum(least(refunded_inr, order_total)), 0),
    coalesce(sum(least(refunded_inr, order_total)) filter (where refunded_inr > 0 and refunded_inr < order_total), 0)
  into v_refunded_amount_inr, v_partial_refunded_inr
  from order_refund_totals;

  v_net_revenue_inr := greatest(0, v_collected_revenue_inr - v_refunded_amount_inr);

  -- Failed payment attempts tracked in `public.payments`
  select
    count(*)::integer,
    coalesce(round(sum(amount_subunits)::numeric / 100.0, 2), 0)
  into v_failed_payments_count, v_failed_payments_inr
  from public.payments
  where status = 'failed'
    and created_at >= p_from and created_at <= p_to;

  if v_paid_orders > 0 then
    v_aov := round(v_collected_revenue_inr / v_paid_orders, 2);
  end if;

  -- Revenue time-series (bucketed by day/week/month)
  select coalesce(jsonb_agg(row_to_json(t) order by t.bucket), '[]'::jsonb)
  into v_series
  from (
    select
      to_char(date_trunc(v_gran, o.created_at), 'YYYY-MM-DD') as bucket,
      count(*)::integer as orders,
      coalesce(sum(
        coalesce(
          (
            select round(max(pm.amount_subunits)::numeric / 100.0, 2)
            from public.payments pm
            where pm.order_id = o.id
              and pm.status in ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
          ),
          case
            when o.payment_method = 'cod' and o.fulfillment_status = 'delivered' then o.total_inr::numeric
            when o.payment_status in ('paid', 'partially_refunded', 'refunded')
                 and not exists (select 1 from public.payments pm2 where pm2.order_id = o.id)
              then o.total_inr::numeric
            else 0
          end
        )
      ), 0)::numeric as revenue,
      coalesce(sum(o.total_inr) filter (where o.fulfillment_status <> 'cancelled'), 0)::numeric as "grossSales"
    from public.orders o
    where o.created_at >= p_from and o.created_at <= p_to
    group by date_trunc(v_gran, o.created_at)
  ) t;

  -- Top products from order_items (collected/confirmed non-cancelled orders)
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_top_products
  from (
    select
      oi.product_id as "productId",
      max(oi.product_name) as "productName",
      sum(oi.quantity)::integer as "unitsSold",
      sum(oi.line_total_inr)::numeric as "revenueINR"
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where o.created_at >= p_from and o.created_at <= p_to
      and o.fulfillment_status <> 'cancelled'
      and (
        o.payment_status in ('paid', 'partially_refunded')
        or (o.payment_method = 'cod' and o.fulfillment_status = 'delivered')
      )
    group by oi.product_id
    order by sum(oi.line_total_inr) desc
    limit 10
  ) t;

  -- Category breakdown
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_by_category
  from (
    select
      coalesce(p.category_slug, 'uncategorized') as "categorySlug",
      sum(oi.quantity)::integer as "unitsSold",
      sum(oi.line_total_inr)::numeric as "revenueINR"
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    left join public.products p on p.id = oi.product_id
    where o.created_at >= p_from and o.created_at <= p_to
      and o.fulfillment_status <> 'cancelled'
      and (
        o.payment_status in ('paid', 'partially_refunded')
        or (o.payment_method = 'cod' and o.fulfillment_status = 'delivered')
      )
    group by coalesce(p.category_slug, 'uncategorized')
    order by sum(oi.line_total_inr) desc
  ) t;

  -- Payment method breakdown
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_by_payment_method
  from (
    select
      o.payment_method as "paymentMethod",
      count(*)::integer as orders,
      coalesce(sum(
        coalesce(
          (
            select round(max(pm.amount_subunits)::numeric / 100.0, 2)
            from public.payments pm
            where pm.order_id = o.id
              and pm.status in ('captured', 'partially_refunded', 'fully_refunded', 'refunded')
          ),
          case
            when o.payment_method = 'cod' and o.fulfillment_status = 'delivered' then o.total_inr::numeric
            when o.payment_status in ('paid', 'partially_refunded', 'refunded')
                 and not exists (select 1 from public.payments pm2 where pm2.order_id = o.id)
              then o.total_inr::numeric
            else 0
          end
        )
      ), 0)::numeric as "revenueINR"
    from public.orders o
    where o.created_at >= p_from and o.created_at <= p_to
      and o.fulfillment_status <> 'cancelled'
    group by o.payment_method
    order by "revenueINR" desc
  ) t;

  return jsonb_build_object(
    'summary', jsonb_build_object(
      'totalOrders', v_total_orders,
      'paidOrders', v_paid_orders,
      'pendingOrders', v_pending_orders,
      'cancelledOrders', v_cancelled_orders,
      'refundedOrders', v_refunded_orders,
      'grossSalesINR', v_gross_sales_inr,
      'grossRevenueINR', v_collected_revenue_inr,
      'collectedRevenueINR', v_collected_revenue_inr,
      'refundedAmountINR', v_refunded_amount_inr,
      'partialRefundedAmountINR', v_partial_refunded_inr,
      'netRevenueINR', v_net_revenue_inr,
      'failedPaymentsCount', v_failed_payments_count,
      'failedPaymentsAmountINR', v_failed_payments_inr,
      'averageOrderValueINR', v_aov
    ),
    'series', v_series,
    'topProducts', v_top_products,
    'byCategory', v_by_category,
    'byPaymentMethod', v_by_payment_method
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 8. LOCK DOWN ALL NEW / UPDATED SECURITY-DEFINER RPCs TO SERVICE_ROLE ONLY
-- -----------------------------------------------------------------------------

revoke all on function public.upsert_payment_ledger(uuid, text, text, text, text, text, integer, text, text, integer, text, text, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.upsert_payment_ledger(uuid, text, text, text, text, text, integer, text, text, integer, text, text, integer, text, jsonb) to service_role;

revoke all on function public.begin_webhook_processing(text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.begin_webhook_processing(text, text, text, jsonb) to service_role;

revoke all on function public.complete_webhook_processing(text, text) from public, anon, authenticated;
grant execute on function public.complete_webhook_processing(text, text) to service_role;

revoke all on function public.fail_webhook_processing(text, text, text) from public, anon, authenticated;
grant execute on function public.fail_webhook_processing(text, text, text) to service_role;

revoke all on function public.adjust_inventory_atomic(text, text, text, integer, text, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.adjust_inventory_atomic(text, text, text, integer, text, text, uuid, text, text) to service_role;

revoke all on function public.reserve_stock_atomic(text, text, jsonb, integer) from public, anon, authenticated;
grant execute on function public.reserve_stock_atomic(text, text, jsonb, integer) to service_role;

revoke all on function public.commit_stock_reservation(text) from public, anon, authenticated;
grant execute on function public.commit_stock_reservation(text) to service_role;

revoke all on function public.release_stock_reservation(text, text) from public, anon, authenticated;
grant execute on function public.release_stock_reservation(text, text) to service_role;

revoke all on function public.release_expired_stock_reservations() from public, anon, authenticated;
grant execute on function public.release_expired_stock_reservations() to service_role;

revoke all on function public.approve_return_restock_atomic(text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.approve_return_restock_atomic(text, text, text, uuid, text) to service_role;

revoke all on function public.create_order_atomic(text, text, text, uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, integer, integer, integer, integer, text, text, text, text, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.create_order_atomic(text, text, text, uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, integer, integer, integer, integer, text, text, text, text, jsonb, jsonb, text) to service_role;

revoke all on function public.sync_product_images_atomic(text, jsonb) from public, anon, authenticated;
grant execute on function public.sync_product_images_atomic(text, jsonb) to service_role;

revoke all on function public.get_admin_analytics(timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function public.get_admin_analytics(timestamptz, timestamptz, text) to service_role;
