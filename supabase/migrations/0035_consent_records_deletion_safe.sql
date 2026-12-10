-- =============================================================================
-- MK TRADERS — CONSENT RECORDS: ACCOUNT-DELETION-SAFE APPEND-ONLY LEDGER
-- Migration 0034 (NOTE: renumber / retarget table name if local history differs;
-- this file targets public.consent_records as defined in migration 0032).
--
-- Problem: user_id references auth.users(id) ON DELETE SET NULL, but the unconditional
-- UPDATE-blocking trigger rejects the FK's own SET NULL update, so deleting an Auth user
-- who has consent history fails.
--
-- Fix: the UPDATE trigger now allows exactly one transition — user_id: <uuid> -> NULL — and
-- only when that auth user no longer exists, with every other column unchanged. All other
-- UPDATEs and every DELETE stay blocked.
-- =============================================================================

create or replace function public.prevent_consent_records_update()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if old.user_id is not null
     and new.user_id is null
     and not exists (select 1 from auth.users u where u.id = old.user_id)
     and new.id                 is not distinct from old.id
     and new.subject_email_hash is not distinct from old.subject_email_hash
     and new.reference_id       is not distinct from old.reference_id
     and new.consent_category   is not distinct from old.consent_category
     and new.consent_purpose    is not distinct from old.consent_purpose
     and new.status             is not distinct from old.status
     and new.policy_version     is not distinct from old.policy_version
     and new.source             is not distinct from old.source
     and new.metadata           is not distinct from old.metadata
     and new.created_at         is not distinct from old.created_at
  then
    return new;
  end if;

  raise exception 'public.consent_records is append-only; only account-deletion anonymization of user_id is permitted.';
end;
$$;

drop trigger if exists trg_prevent_consent_records_update on public.consent_records;
create trigger trg_prevent_consent_records_update
  before update on public.consent_records
  for each row
  execute function public.prevent_consent_records_update();

-- DELETE remains unconditionally blocked by trg_prevent_consent_records_delete (0032).

-- Privileges: clients read own rows only; Worker (service_role) may only insert and select.
revoke all on table public.consent_records from anon, authenticated, service_role;
grant select on table public.consent_records to authenticated;
grant select, insert on table public.consent_records to service_role;
