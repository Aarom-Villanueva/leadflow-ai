begin;
-- LF-031: private invitation table, trusted functions and extended administration audit. Additive over 0001-0005.
-- Drain the previous application before applying: see docs/INVITATIONS-LOCAL.md.
create table organization_invitations(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references organizations(id),
 email text not null check(email=lower(email) and char_length(email) between 3 and 254 and email~'^[^@\s]+@[^@\s]+\.[^@\s]+$'),
 role text not null check(role in('admin','sales')),
 token_hash text not null unique check(token_hash~'^[a-f0-9]{64}$'),
 invited_by text not null,
 status text not null default 'pending' check(status in('pending','accepted','revoked','expired')),
 version integer not null default 1 check(version>0),
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 accepted_by text,accepted_at timestamptz,accepted_membership_id uuid references memberships(id),
 revoked_by text,revoked_at timestamptz,
 foreign key(organization_id,invited_by) references memberships(organization_id,user_id),
 check(expires_at>created_at),
 check((status='accepted')=(accepted_by is not null and accepted_at is not null and accepted_membership_id is not null)),
 check((status='revoked')=(revoked_by is not null and revoked_at is not null))
);
create unique index organization_invitations_pending_idx on organization_invitations(organization_id,email) where status='pending';
create index organization_invitations_list_idx on organization_invitations(organization_id,created_at desc,id desc);
alter table organization_invitations enable row level security;
-- Private: no policies and no runtime grants. The functions below are the only runtime path.
revoke all on organization_invitations from public;

create function lf_invitation_guard() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
 if new.id<>old.id or new.organization_id<>old.organization_id or new.email<>old.email or new.role<>old.role or new.token_hash<>old.token_hash
  or new.invited_by<>old.invited_by or new.created_at<>old.created_at or new.expires_at<>old.expires_at then
  raise exception 'immutable invitation' using errcode='23514';end if;
 if old.status<>'pending' then raise exception 'terminal invitation' using errcode='23514';end if;
 new.version:=old.version+1;
 return new;
end;$$;
create trigger organization_invitation_guard before update on organization_invitations for each row execute function lf_invitation_guard();

create function lf_invitation_create(p_org uuid,p_request uuid,p_input jsonb,p_token_hash text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor public.memberships;prior public.organization_admin_requests;existing public.memberships;inv public.organization_invitations;
 fingerprint text;e text;r text;result jsonb;
begin
 if p_request is null or p_input is null or jsonb_typeof(p_input)<>'object' or octet_length(p_input::text)>2048 or p_token_hash is null or p_token_hash!~'^[a-f0-9]{64}$'
  or not(p_input?&array['email','role']) or exists(select 1 from jsonb_object_keys(p_input) k where k not in('email','role')) then
  raise exception 'invalid input' using errcode='22023';end if;
 actor:=public.lf_admin_access(p_org,true);
 fingerprint:=encode(sha256(convert_to('invite'||p_input::text,'UTF8')),'hex');
 select * into prior from public.organization_admin_requests where organization_id=p_org and actor_user_id=actor.user_id and request_id=p_request;
 if found then
  if prior.request_hash<>fingerprint then raise exception 'IDEMPOTENCY_CONFLICT' using errcode='P0001';end if;
  return prior.result||jsonb_build_object('replayed',true,'hashMatches',coalesce((select i.token_hash=p_token_hash from public.organization_invitations i where i.id=(prior.result#>>'{result,id}')::uuid),false));
 end if;
 if jsonb_typeof(p_input->'email')<>'string' or jsonb_typeof(p_input->'role')<>'string' then raise exception 'invalid input' using errcode='22023';end if;
 e:=p_input->>'email';r:=p_input->>'role';
 if e<>lower(e) or char_length(e) not between 3 and 254 or e!~'^[^@\s]+@[^@\s]+\.[^@\s]+$' or r not in('admin','sales') then raise exception 'invalid input' using errcode='22023';end if;
 select m.* into existing from public.memberships m join public."user" u on u.id=m.user_id where m.organization_id=p_org and lower(u.email)=e;
 if found then
  if existing.revoked_at is null then raise exception 'ALREADY_MEMBER' using errcode='P0001';end if;
  raise exception 'MEMBERSHIP_REVOKED' using errcode='P0001';
 end if;
 update public.organization_invitations set status='expired' where organization_id=p_org and email=e and status='pending' and expires_at<=clock_timestamp();
 if exists(select 1 from public.organization_invitations where organization_id=p_org and email=e and status='pending') then raise exception 'PENDING_EXISTS' using errcode='P0001';end if;
 if(select count(*) from public.organization_invitations where organization_id=p_org and status='pending' and expires_at>clock_timestamp())>=50 then raise exception 'TOO_MANY_PENDING' using errcode='P0001';end if;
 insert into public.organization_invitations(organization_id,email,role,token_hash,invited_by,expires_at)
  values(p_org,e,r,p_token_hash,actor.user_id,clock_timestamp()+interval '7 days') returning * into inv;
 insert into public.organization_audit(organization_id,actor_user_id,action,entity_id,request_id,safe_metadata)
  values(p_org,actor.user_id,'invitation.created',inv.id,p_request,jsonb_build_object('role',r,'version',inv.version));
 result:=jsonb_build_object('requestId',p_request,'operation','invite','result',jsonb_build_object('id',inv.id,'version',inv.version,'status','pending','expiresAt',inv.expires_at));
 insert into public.organization_admin_requests(organization_id,actor_user_id,request_id,request_hash,result) values(p_org,actor.user_id,p_request,fingerprint,result);
 return result||jsonb_build_object('replayed',false,'hashMatches',true);
end;$$;

create function lf_invitation_revoke(p_org uuid,p_request uuid,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor public.memberships;prior public.organization_admin_requests;inv public.organization_invitations;fingerprint text;result jsonb;
begin
 if p_request is null or p_input is null or jsonb_typeof(p_input)<>'object' or octet_length(p_input::text)>2048
  or not(p_input?&array['invitationId','version']) or exists(select 1 from jsonb_object_keys(p_input) k where k not in('invitationId','version')) then
  raise exception 'invalid input' using errcode='22023';end if;
 actor:=public.lf_admin_access(p_org,true);
 fingerprint:=encode(sha256(convert_to('revoke-invitation'||p_input::text,'UTF8')),'hex');
 select * into prior from public.organization_admin_requests where organization_id=p_org and actor_user_id=actor.user_id and request_id=p_request;
 if found then
  if prior.request_hash<>fingerprint then raise exception 'IDEMPOTENCY_CONFLICT' using errcode='P0001';end if;
  return prior.result||jsonb_build_object('replayed',true);
 end if;
 select * into inv from public.organization_invitations where id=(p_input->>'invitationId')::uuid and organization_id=p_org for update;
 if not found then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 if inv.version is distinct from (p_input->>'version')::integer then raise exception 'VERSION_CONFLICT' using errcode='P0001';end if;
 if inv.status='accepted' then raise exception 'ALREADY_ACCEPTED' using errcode='P0001';end if;
 if inv.status<>'pending' or inv.expires_at<=clock_timestamp() then raise exception 'INVALID_STATE' using errcode='P0001';end if;
 update public.organization_invitations set status='revoked',revoked_by=actor.user_id,revoked_at=clock_timestamp() where id=inv.id returning * into inv;
 insert into public.organization_audit(organization_id,actor_user_id,action,entity_id,request_id,safe_metadata)
  values(p_org,actor.user_id,'invitation.revoked',inv.id,p_request,jsonb_build_object('role',inv.role,'version',inv.version));
 result:=jsonb_build_object('requestId',p_request,'operation','revoke','result',jsonb_build_object('id',inv.id,'version',inv.version,'status','revoked'));
 insert into public.organization_admin_requests(organization_id,actor_user_id,request_id,request_hash,result) values(p_org,actor.user_id,p_request,fingerprint,result);
 return result||jsonb_build_object('replayed',false);
end;$$;

create function lf_invitation_list(p_org uuid,p_at timestamptz,p_id uuid,p_limit integer) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
 perform public.lf_admin_access(p_org,false);
 if p_limit is null or p_limit<1 or p_limit>51 or (p_at is null)<>(p_id is null) then raise exception 'invalid cursor' using errcode='22023';end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r."cursorAt" desc,r.id desc),'[]'::jsonb) into result from(
  select i.id,i.email,i.role,case when i.status='pending' and i.expires_at<=clock_timestamp() then 'expired' else i.status end as status,i.version,
   i.created_at as "createdAt",i.expires_at as "expiresAt",u.name as "invitedByName",
   to_char(i.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "cursorAt"
  from public.organization_invitations i left join public."user" u on u.id=i.invited_by
  where i.organization_id=p_org and(p_at is null or(i.created_at,i.id)<(p_at,p_id)) order by i.created_at desc,i.id desc limit p_limit
 )r;
 return result;
end;$$;

create function lf_invitation_inspect(p_token_hash text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor text:=nullif(current_setting('app.user_id',true),'');inv public.organization_invitations;usr record;org_name text;
begin
 if actor is null or p_token_hash is null or p_token_hash!~'^[a-f0-9]{64}$' then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 select * into inv from public.organization_invitations where token_hash=p_token_hash;
 if not found then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 select email,"emailVerified" into usr from public."user" where id=actor;
 if not found then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 select name into org_name from public.organizations where id=inv.organization_id;
 return jsonb_build_object('organizationName',org_name,'role',inv.role,'status',case when inv.status='pending' and inv.expires_at<=clock_timestamp() then 'expired' else inv.status end,
  'expiresAt',inv.expires_at,'recipientMatches',lower(usr.email)=inv.email,'emailVerified',usr."emailVerified");
end;$$;

create function lf_invitation_accept(p_request uuid,p_token_hash text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare actor text:=nullif(current_setting('app.user_id',true),'');inv public.organization_invitations;inviter public.memberships;existing public.memberships;
 created public.memberships;prior public.organization_admin_requests;usr record;fingerprint text;result jsonb;
begin
 if actor is null or p_request is null or p_token_hash is null or p_token_hash!~'^[a-f0-9]{64}$' then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 select * into inv from public.organization_invitations where token_hash=p_token_hash;
 if not found then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 -- Lock order shared with administration and commercial operations: organization, then the invitation, then memberships.
 perform 1 from public.organizations where id=inv.organization_id for update;
 select * into inv from public.organization_invitations where id=inv.id for update;
 fingerprint:=encode(sha256(convert_to('accept'||p_token_hash,'UTF8')),'hex');
 if inv.status='accepted' then
  if inv.accepted_by=actor then
   select * into prior from public.organization_admin_requests where organization_id=inv.organization_id and actor_user_id=actor and request_id=p_request;
   if found and prior.request_hash=fingerprint and exists(select 1 from public.memberships where id=inv.accepted_membership_id and revoked_at is null) then
    return prior.result||jsonb_build_object('replayed',true);
   end if;
  end if;
  raise exception 'TOKEN_USED' using errcode='P0001';
 end if;
 if inv.status='revoked' then raise exception 'REVOKED' using errcode='P0001';end if;
 if inv.status='expired' or inv.expires_at<=clock_timestamp() then raise exception 'EXPIRED' using errcode='P0001';end if;
 select email,"emailVerified" into usr from public."user" where id=actor;
 if not found then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 if lower(usr.email)<>inv.email then raise exception 'RECIPIENT_MISMATCH' using errcode='P0001';end if;
 if not usr."emailVerified" then raise exception 'EMAIL_NOT_VERIFIED' using errcode='P0001';end if;
 -- Policy: the inviter must still be an active owner or admin at the moment of acceptance.
 select * into inviter from public.memberships where organization_id=inv.organization_id and user_id=inv.invited_by and revoked_at is null for share;
 if not found or inviter.role not in('owner','admin') then raise exception 'INVITER_NOT_AUTHORIZED' using errcode='P0001';end if;
 select * into existing from public.memberships where organization_id=inv.organization_id and user_id=actor for update;
 if found then
  if existing.revoked_at is null then raise exception 'ALREADY_MEMBER' using errcode='P0001';end if;
  raise exception 'MEMBERSHIP_REVOKED' using errcode='P0001';
 end if;
 insert into public.memberships(organization_id,user_id,role) values(inv.organization_id,actor,inv.role) returning * into created;
 update public.organization_invitations set status='accepted',accepted_by=actor,accepted_at=clock_timestamp(),accepted_membership_id=created.id where id=inv.id returning * into inv;
 insert into public.organization_audit(organization_id,actor_user_id,action,entity_id,request_id,safe_metadata)
  values(inv.organization_id,actor,'invitation.accepted',inv.id,p_request,jsonb_build_object('role',inv.role,'version',inv.version));
 result:=jsonb_build_object('requestId',p_request,'operation','accept','result',jsonb_build_object('organizationId',inv.organization_id,'membershipId',created.id,'role',created.role));
 insert into public.organization_admin_requests(organization_id,actor_user_id,request_id,request_hash,result) values(inv.organization_id,actor,p_request,fingerprint,result);
 return result||jsonb_build_object('replayed',false);
end;$$;

-- Delivery sweep (local lab): effective state of the invitation that owns a token hash, or null. Receives only a hash of a 256-bit token.
create function lf_invitation_delivery_state(p_token_hash text) returns text language sql security definer set search_path=pg_catalog as $$
 select case when i.status='pending' and i.expires_at<=clock_timestamp() then 'expired' else i.status end
 from public.organization_invitations i where p_token_hash~'^[a-f0-9]{64}$' and i.token_hash=p_token_hash
$$;

-- Administration audit now also lists the invitation events (same body as 0005 plus three actions).
create or replace function lf_admin_audit(p_org uuid,p_at timestamptz,p_id uuid,p_limit integer) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
 perform public.lf_admin_access(p_org,false);
 if p_limit is null or p_limit<1 or p_limit>51 or (p_at is null)<>(p_id is null) then raise exception 'invalid cursor' using errcode='22023';end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r."cursorAt" desc,r.id desc),'[]'::jsonb) into result from(
  select a.id,a.action,a.entity_id as "entityId",a.actor_user_id as "actorUserId",u.name as "actorName",a.request_id as "requestId",a.created_at as "createdAt",a.safe_metadata as metadata,
   to_char(a.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "cursorAt"
  from public.organization_audit a left join public."user" u on u.id=a.actor_user_id
  where a.organization_id=p_org and a.action in('organization.created','organization.profile_updated','membership.role_updated','membership.revoked','membership.restored','ownership.transferred','invitation.created','invitation.revoked','invitation.accepted')
   and(p_at is null or(a.created_at,a.id)<(p_at,p_id)) order by a.created_at desc,a.id desc limit p_limit
 )r;
 return result;
end;$$;

revoke all on function lf_invitation_guard(),lf_invitation_create(uuid,uuid,jsonb,text),lf_invitation_revoke(uuid,uuid,jsonb),lf_invitation_list(uuid,timestamptz,uuid,integer),lf_invitation_inspect(text),lf_invitation_accept(uuid,text),lf_invitation_delivery_state(text) from public;
commit;
