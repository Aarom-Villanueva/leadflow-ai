-- LF-033. Apply once through scripts/imports/migrate.mjs, as the provisioner, after 0007.
-- Private staging for lead imports: only the person who uploaded the file, while owner/admin of the organization, sees it, and nothing is
-- visible once expires_at has passed or the batch was discarded, even before the physical purge (D-005bis layer 1). The original file is
-- never stored: only its digest and the cells already parsed as bounded text.
begin;
create table import_batches(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  created_by text not null,
  file_kind text not null check(file_kind in('csv','xlsx')),
  file_name text not null check(length(file_name) between 1 and 255),
  content_digest text not null check(content_digest ~ '^[0-9a-f]{64}$'),
  status text not null default 'previewed' check(status in('previewed','validated','completed','discarded')),
  headers jsonb not null check(jsonb_typeof(headers)='array' and jsonb_array_length(headers) between 1 and 50),
  row_count integer not null check(row_count between 0 and 5000),
  mapping jsonb check(mapping is null or jsonb_typeof(mapping)='object'),
  mapping_version integer not null default 0 check(mapping_version>=0),
  idempotency_key uuid,
  request_digest text check(request_digest is null or request_digest ~ '^[0-9a-f]{64}$'),
  summary jsonb check(summary is null or jsonb_typeof(summary)='object'),
  expires_at timestamptz(3) not null,
  created_at timestamptz(3) not null default clock_timestamp(),
  confirmed_at timestamptz(3),
  unique(organization_id,id),
  unique(organization_id,idempotency_key),
  foreign key(organization_id,created_by) references memberships(organization_id,user_id),
  check((status='completed')=(idempotency_key is not null and request_digest is not null and summary is not null and confirmed_at is not null))
);
create index import_batches_expiry_idx on import_batches(expires_at);
create index import_batches_owner_idx on import_batches(organization_id,created_by,created_at);

create table import_rows(
  organization_id uuid not null,
  batch_id uuid not null,
  row_number integer not null check(row_number between 2 and 1048576),
  cells jsonb not null check(jsonb_typeof(cells)='array' and jsonb_array_length(cells)<=50),
  extra_cells boolean not null default false,
  status text not null default 'pending' check(status in('pending','created','duplicate','ambiguous','invalid','omitted')),
  error_code text check(error_code is null or error_code ~ '^[A-Z_]{3,40}$'),
  lead_id uuid,
  primary key(organization_id,batch_id,row_number),
  foreign key(organization_id,batch_id) references import_batches(organization_id,id) on delete cascade,
  foreign key(organization_id,lead_id) references leads(organization_id,id),
  check((status='created')=(lead_id is not null))
);

alter table import_batches enable row level security;
alter table import_rows enable row level security;
-- Visible only to its creator, while owner/admin with a current membership, inside the batch's organization context and before expiry.
-- Expiry uses the real clock (clock_timestamp), not now(): now() is frozen when the transaction starts, so a statement that waited on locks
-- past expires_at would still see the batch (contract v2).
create policy import_batches_owner on import_batches for all
  using(organization_id::text=current_setting('app.organization_id',true) and created_by=current_setting('app.user_id',true)
    and status<>'discarded' and expires_at>clock_timestamp()
    and exists(select 1 from memberships m where m.organization_id=import_batches.organization_id and m.user_id=current_setting('app.user_id',true) and m.revoked_at is null and m.role in('owner','admin')))
  with check(organization_id::text=current_setting('app.organization_id',true) and created_by=current_setting('app.user_id',true)
    and exists(select 1 from memberships m where m.organization_id=import_batches.organization_id and m.user_id=current_setting('app.user_id',true) and m.revoked_at is null and m.role in('owner','admin')));
create policy import_rows_owner on import_rows for all
  using(organization_id::text=current_setting('app.organization_id',true)
    and exists(select 1 from import_batches b where b.organization_id=import_rows.organization_id and b.id=import_rows.batch_id))
  with check(organization_id::text=current_setting('app.organization_id',true)
    and exists(select 1 from import_batches b where b.organization_id=import_rows.organization_id and b.id=import_rows.batch_id));

create function lf_import_batch_guard() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_op='INSERT' then
    if new.created_by is distinct from nullif(current_setting('app.user_id',true),'') then raise exception 'creator must be the actor' using errcode='42501'; end if;
    new.status:='previewed'; new.mapping:=null; new.mapping_version:=0; new.idempotency_key:=null; new.request_digest:=null; new.summary:=null; new.confirmed_at:=null;
    new.created_at:=clock_timestamp(); new.expires_at:=new.created_at+interval '24 hours';
    return new;
  end if;
  if new.id<>old.id or new.organization_id<>old.organization_id or new.created_by<>old.created_by or new.file_kind<>old.file_kind or new.file_name<>old.file_name
     or new.content_digest<>old.content_digest or new.headers<>old.headers or new.row_count<>old.row_count or new.created_at<>old.created_at then
    raise exception 'immutable import batch' using errcode='23514';
  end if;
  -- Expiry can only move earlier; completed and discarded are terminal.
  if new.expires_at>old.expires_at then raise exception 'expiry cannot be extended' using errcode='23514'; end if;
  if old.status in('completed','discarded') and (new.status<>old.status or new.mapping is distinct from old.mapping or new.summary is distinct from old.summary
     or new.idempotency_key is distinct from old.idempotency_key or new.mapping_version<>old.mapping_version) then
    raise exception 'import batch already closed' using errcode='23514';
  end if;
  if new.status='completed' and old.status not in('validated','completed') then raise exception 'only a validated batch can be confirmed' using errcode='23514'; end if;
  if new.mapping_version<old.mapping_version then raise exception 'mapping version cannot go back' using errcode='23514'; end if;
  return new;
end; $$;
create trigger import_batch_guard before insert or update on import_batches for each row execute function lf_import_batch_guard();

create function lf_import_row_guard() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_op='UPDATE' and (new.organization_id<>old.organization_id or new.batch_id<>old.batch_id or new.row_number<>old.row_number or new.cells<>old.cells or new.extra_cells<>old.extra_cells) then
    raise exception 'immutable import row' using errcode='23514';
  end if;
  return new;
end; $$;
create trigger import_row_guard before update on import_rows for each row execute function lf_import_row_guard();

-- The confirmation audit is written in the same transaction as the leads it created; its failure rolls everything back. Counters only.
create function lf_import_record() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if new.status='completed' and old.status<>'completed' then
    insert into public.organization_audit(organization_id,actor_user_id,action,entity_id,request_id,safe_metadata)
      values(new.organization_id,nullif(current_setting('app.user_id',true),''),'import.confirmed',new.id,nullif(current_setting('app.request_id',true),'')::uuid,
        jsonb_build_object('kind',new.file_kind,'total',(new.summary->>'total')::int,'created',(new.summary->>'created')::int,'duplicates',(new.summary->>'duplicates')::int,
          'invalid',(new.summary->>'invalid')::int,'omitted',(new.summary->>'omitted')::int,'ambiguous',(new.summary->>'ambiguous')::int));
  end if;
  return new;
end; $$;
create trigger import_record after update on import_batches for each row execute function lf_import_record();

-- Discarding cannot be a plain UPDATE under this RLS: PostgreSQL checks the new row against the read policy, which hides discarded batches.
-- This narrow function applies exactly the same visibility conditions and only moves an open batch to 'discarded'.
create function lf_import_discard(p_org uuid,p_id uuid) returns boolean language plpgsql security definer set search_path=pg_catalog as $$
begin
  update public.import_batches b set status='discarded'
   where b.organization_id=p_org and b.id=p_id and p_org::text=current_setting('app.organization_id',true)
     and b.created_by=nullif(current_setting('app.user_id',true),'') and b.status in('previewed','validated') and b.expires_at>clock_timestamp()
     and exists(select 1 from public.memberships m where m.organization_id=p_org and m.user_id=b.created_by and m.revoked_at is null and m.role in('owner','admin'));
  return found;
end; $$;

revoke all on function lf_import_batch_guard(),lf_import_row_guard(),lf_import_record(),lf_import_discard(uuid,uuid) from public;
revoke all on import_batches,import_rows from public;
commit;
