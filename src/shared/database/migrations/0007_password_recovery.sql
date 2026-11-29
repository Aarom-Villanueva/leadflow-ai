-- LF-032 contract v3. Apply once through scripts/recovery/migrate.mjs, as the provisioner, after 0006.
-- Coordination of password recovery lives inside the same transactions that produce its effects: losing a connection loses its transaction,
-- and PostgreSQL rolls it back whole. Better Auth keeps validating, consuming, revoking and writing; these triggers only order and refuse.
begin;
-- Credential version: 0 when the account is created, +1 on every password change, never changed any other way.
alter table "account" add column credential_version bigint not null default 0;
-- Version of the account when a recovery link was issued (all rows of "verification" are recovery links in this application).
alter table "verification" add column credential_version bigint;
-- Version the HTTP boundary read before Better Auth verified the password of this sign-in (or 0 at sign-up).
alter table "session" add column "credentialVersion" bigint;

create function lf_recovery_account_version() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if new.password is distinct from old.password then
    -- A recovery in this transaction consumed a link sealed with an older version: the change is refused and everything rolls back.
    if current_setting('lf032.reset_user', true) = new."userId"
       and current_setting('lf032.reset_version', true) is distinct from old.credential_version::text then
      raise exception 'recovery link predates the current password' using errcode = 'LF032';
    end if;
    new.credential_version := old.credential_version + 1;
  else
    new.credential_version := old.credential_version;
  end if;
  return new;
end;
$$;
create trigger lf_recovery_account_version before update on "account" for each row execute function lf_recovery_account_version();

create function lf_recovery_seal_link() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_op = 'INSERT' then
    new.credential_version := (select a.credential_version from public."account" a where a."userId" = new.value and a."providerId" = 'credential');
  else
    new.credential_version := old.credential_version;
  end if;
  return new;
end;
$$;
create trigger lf_recovery_seal_link before insert or update on "verification" for each row execute function lf_recovery_seal_link();

create function lf_recovery_consume_link() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  -- First statement of Better Auth's recovery transaction: the account row is locked before any other effect, so concurrent recoveries
  -- and session insertions of the account queue behind it. The sealed version is kept for the password write of this transaction.
  perform 1 from public."account" a where a."userId" = old.value and a."providerId" = 'credential' for update;
  perform set_config('lf032.reset_user', old.value, true);
  perform set_config('lf032.reset_version', coalesce(old.credential_version::text, 'none'), true);
  return old;
end;
$$;
create trigger lf_recovery_consume_link before delete on "verification" for each row execute function lf_recovery_consume_link();

create function lf_recovery_session_guard() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare current_version bigint;
begin
  -- Waits for any recovery holding the account and then compares against the committed version.
  select a.credential_version into current_version from public."account" a where a."userId" = new."userId" and a."providerId" = 'credential' for share;
  if new."credentialVersion" is null or current_version is null or new."credentialVersion" <> current_version then
    raise exception 'the password changed while signing in' using errcode = 'LF033';
  end if;
  return new;
end;
$$;
create trigger lf_recovery_session_guard before insert on "session" for each row execute function lf_recovery_session_guard();

revoke all on function lf_recovery_account_version(), lf_recovery_seal_link(), lf_recovery_consume_link(), lf_recovery_session_guard() from public;
commit;
