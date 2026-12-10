-- Manual verification against a LOCAL/disposable database only (never hosted production).
begin;
  insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000aa', 'consent-test@example.invalid');
  insert into public.consent_records (user_id, consent_category, consent_purpose, status, policy_version, source)
  values ('00000000-0000-0000-0000-0000000000aa', 'terms_and_privacy', 'test', 'granted', 'v1', 'signup');

  -- 1. Deleting the auth user must succeed and keep the row, anonymized.
  delete from auth.users where id = '00000000-0000-0000-0000-0000000000aa';
  do $$ begin
    if (select count(*) from public.consent_records where consent_purpose = 'test' and user_id is null) <> 1 then
      raise exception 'consent history not preserved after auth user deletion';
    end if;
  end $$;

  -- 2. Arbitrary UPDATE must fail.
  do $$ begin
    begin
      update public.consent_records set status = 'withdrawn' where consent_purpose = 'test';
      raise exception 'UPDATE unexpectedly succeeded';
    exception when others then
      if sqlerrm like 'UPDATE unexpectedly%' then raise; end if;
    end;
  end $$;

  -- 3. DELETE must fail.
  do $$ begin
    begin
      delete from public.consent_records where consent_purpose = 'test';
      raise exception 'DELETE unexpectedly succeeded';
    exception when others then
      if sqlerrm like 'DELETE unexpectedly%' then raise; end if;
    end;
  end $$;
rollback;
