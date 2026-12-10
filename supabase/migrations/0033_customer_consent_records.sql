-- =============================================================================
-- MK TRADERS — CUSTOMER CONSENT & POLICY ACKNOWLEDGEMENT RECORDS
-- Migration 0033
--
-- Append-only, DPDP Act 2023 aligned record of customer policy acceptances,
-- order terms acknowledgements, enquiry privacy notices, and optional
-- marketing consent grants/withdrawals.
--
-- Security invariants:
--   1. Append-only history: UPDATE and DELETE are blocked at both RLS and
--      trigger level so prior grants and withdrawals remain auditable.
--   2. Strict RLS: authenticated customers can SELECT only their own rows
--      (auth.uid() = user_id); anon cannot read or write directly.
--   3. Server-side writes: Worker API writes via service_role after deriving
--      user identity strictly from verified Supabase JWTs (never client IDs).
-- =============================================================================

create table if not exists public.consent_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  subject_email_hash text,
  reference_id text,
  consent_category text not null check (
    consent_category in (
      'terms_and_privacy',
      'marketing_communications',
      'order_terms_acknowledgement',
      'enquiry_privacy_notice'
    )
  ),
  consent_purpose text not null,
  status text not null check (status in ('granted', 'withdrawn')),
  policy_version text not null,
  source text not null check (
    source in (
      'signup',
      'oauth_acknowledgement',
      'account_settings',
      'checkout',
      'payment',
      'contact_form',
      'bulk_enquiry',
      'product_enquiry',
      'restock_alert'
    )
  ),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_consent_records_user_category_created
  on public.consent_records (user_id, consent_category, created_at desc)
  where user_id is not null;

create index if not exists idx_consent_records_reference_id
  on public.consent_records (reference_id)
  where reference_id is not null;

create index if not exists idx_consent_records_email_hash_created
  on public.consent_records (subject_email_hash, created_at desc)
  where subject_email_hash is not null;

create index if not exists idx_consent_records_created_at
  on public.consent_records (created_at desc);

-- Enforce immutability (append-only consent ledger)
create or replace function public.prevent_consent_records_mutation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  raise exception 'public.consent_records is append-only; insert a new row to record consent changes or withdrawals.';
end;
$$;

drop trigger if exists trg_prevent_consent_records_update on public.consent_records;
create trigger trg_prevent_consent_records_update
  before update on public.consent_records
  for each row
  execute function public.prevent_consent_records_mutation();

drop trigger if exists trg_prevent_consent_records_delete on public.consent_records;
create trigger trg_prevent_consent_records_delete
  before delete on public.consent_records
  for each row
  execute function public.prevent_consent_records_mutation();

alter table public.consent_records enable row level security;

-- Revoke broad client write privileges; Worker uses service_role for validated inserts
revoke all on table public.consent_records from anon, authenticated;
grant select on table public.consent_records to authenticated;

drop policy if exists "consent_records_select_own" on public.consent_records;
create policy "consent_records_select_own"
  on public.consent_records
  for select
  to authenticated
  using (auth.uid() = user_id);
