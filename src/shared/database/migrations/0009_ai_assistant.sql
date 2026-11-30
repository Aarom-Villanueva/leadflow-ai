-- LF-034. Apply once through scripts/ai/migrate.mjs, as the provisioner, after 0008.
-- Persistent usage controls for the AI assistant. The runtime role has no direct privilege on these tables: every transition goes through the
-- narrow SECURITY DEFINER functions below, which take the actor and organization from the transaction context, never from arguments.
begin;
-- One row per UTC day for the whole installation, shared by every organization and instance. 20 is LeadFlow's own limit, not a Google quota.
create table ai_usage_days(
  day date primary key,
  used integer not null default 0 check(used between 0 and 20)
);

create table ai_requests(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id text not null,
  lead_id uuid not null,
  action text not null check(action in('summary','recommendations','draft')),
  idempotency_key uuid not null,
  request_digest text not null check(request_digest ~ '^[0-9a-f]{64}$'),
  status text not null check(status in('reserved','sent','completed','failed','uncertain','released')),
  provider text not null check(provider in('simulated','gemini')),
  model text not null check(model ~ '^[a-z0-9.-]{1,64}$'),
  prompt_version text not null check(prompt_version ~ '^[a-z0-9.-]{1,32}$'),
  usage_day date not null,
  lease_until timestamptz(3) not null,
  error_code text check(error_code is null or error_code ~ '^[A-Z_]{3,40}$'),
  output jsonb check(output is null or (jsonb_typeof(output)='object' and octet_length(output::text)<=16000)),
  output_expires_at timestamptz(3),
  prompt_tokens integer check(prompt_tokens is null or prompt_tokens>=0),
  output_tokens integer check(output_tokens is null or output_tokens>=0),
  thought_tokens integer check(thought_tokens is null or thought_tokens>=0),
  total_tokens integer check(total_tokens is null or total_tokens>=0),
  created_at timestamptz(3) not null default clock_timestamp(),
  sent_at timestamptz(3),
  finished_at timestamptz(3),
  unique(organization_id,user_id,idempotency_key),
  foreign key(organization_id,lead_id) references leads(organization_id,id),
  foreign key(organization_id,user_id) references memberships(organization_id,user_id),
  -- The validated output exists only for a completed request; nothing else (prompt, context, instructions) is ever stored.
  check((status='completed')=(output is not null and output_expires_at is not null)),
  check((status in('completed','failed','uncertain'))=(finished_at is not null) or status in('released'))
);
create index ai_requests_active_user_idx on ai_requests(user_id) where status in('reserved','sent');
create index ai_requests_active_org_idx on ai_requests(organization_id) where status in('reserved','sent');
create index ai_requests_lead_idx on ai_requests(organization_id,lead_id,user_id,created_at);
alter table ai_requests enable row level security;
alter table ai_usage_days enable row level security;
revoke all on ai_requests,ai_usage_days from public;

-- Atomic reservation: membership lock, organization lock, user lock (always in this order), idempotency, concurrency (1 per user, 2 per
-- organization among live leases) and the conditional daily increment. Any refusal creates nothing and consumes nothing.
create function lf_ai_reserve(p_org uuid,p_lead uuid,p_action text,p_key uuid,p_digest text,p_provider text,p_model text,p_prompt text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare actor text:=nullif(current_setting('app.user_id',true),''); existing record; today date:=(clock_timestamp() at time zone 'UTC')::date; got integer; rid uuid;
begin
  if actor is null or p_org::text is distinct from current_setting('app.organization_id',true) or public.lf_lock_membership(p_org) is null then
    raise exception 'membership required' using errcode='42501';
  end if;
  if not exists(select 1 from public.leads where organization_id=p_org and id=p_lead) then return jsonb_build_object('result','not_found'); end if;
  perform pg_advisory_xact_lock(hashtextextended('lf034-org:'||p_org::text,0));
  perform pg_advisory_xact_lock(hashtextextended('lf034-user:'||actor,0));
  select id,request_digest into existing from public.ai_requests where organization_id=p_org and user_id=actor and idempotency_key=p_key;
  if found then
    if existing.request_digest<>p_digest then return jsonb_build_object('result','conflict'); end if;
    return jsonb_build_object('result','replay','id',existing.id);
  end if;
  if exists(select 1 from public.ai_requests where user_id=actor and status in('reserved','sent') and lease_until>clock_timestamp()) then
    return jsonb_build_object('result','busy');
  end if;
  if (select count(*) from public.ai_requests where organization_id=p_org and status in('reserved','sent') and lease_until>clock_timestamp())>=2 then
    return jsonb_build_object('result','busy');
  end if;
  insert into public.ai_usage_days(day,used) values(today,1)
    on conflict(day) do update set used=public.ai_usage_days.used+1 where public.ai_usage_days.used<20
    returning used into got;
  if got is null then return jsonb_build_object('result','limit'); end if;
  insert into public.ai_requests(organization_id,user_id,lead_id,action,idempotency_key,request_digest,status,provider,model,prompt_version,usage_day,lease_until)
    values(p_org,actor,p_lead,p_action,p_key,p_digest,'reserved',p_provider,p_model,p_prompt,today,clock_timestamp()+interval '60 seconds') returning id into rid;
  return jsonb_build_object('result','reserved','id',rid);
end; $$;

-- Committed on its own just before calling the provider: from here on the unit counts as consumed whatever happens.
create function lf_ai_mark_sent(p_id uuid) returns boolean language plpgsql security definer set search_path=pg_catalog as $$
begin
  update public.ai_requests set status='sent',sent_at=clock_timestamp(),lease_until=clock_timestamp()+interval '60 seconds'
   where id=p_id and user_id=nullif(current_setting('app.user_id',true),'') and status='reserved' and lease_until>clock_timestamp();
  return found;
end; $$;

-- Only a request that was never marked sent can give its unit back.
create function lf_ai_release(p_id uuid) returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare d date;
begin
  update public.ai_requests set status='released' where id=p_id and user_id=nullif(current_setting('app.user_id',true),'') and status='reserved' returning usage_day into d;
  if not found then return false; end if;
  update public.ai_usage_days set used=used-1 where day=d and used>0;
  return true;
end; $$;

-- Closes a sent request exactly once. A membership revoked during the generation turns it into failed/MEMBERSHIP_REVOKED without output.
-- The audit row carries metadata only: never prompt, context, instructions or the answer.
create function lf_ai_finish(p_id uuid,p_status text,p_code text,p_output jsonb,p_prompt integer,p_out integer,p_thought integer,p_total integer)
returns text language plpgsql security definer set search_path=pg_catalog as $$
declare actor text:=nullif(current_setting('app.user_id',true),''); r record; final text:=p_status; code text:=p_code; result jsonb:=p_output;
begin
  if p_status not in('completed','failed','uncertain') then raise exception 'invalid final status' using errcode='22023'; end if;
  select id,organization_id,lead_id,status,action,provider,model into r from public.ai_requests where id=p_id and user_id=actor for update;
  if not found then return 'missing'; end if;
  if r.status<>'sent' then return r.status; end if;
  if not exists(select 1 from public.memberships where organization_id=r.organization_id and user_id=actor and revoked_at is null) then
    final:='failed'; code:='MEMBERSHIP_REVOKED';
  end if;
  if final<>'completed' then result:=null; end if;
  update public.ai_requests set status=final,error_code=code,output=result,output_expires_at=case when final='completed' then clock_timestamp()+interval '24 hours' end,
    prompt_tokens=p_prompt,output_tokens=p_out,thought_tokens=p_thought,total_tokens=p_total,finished_at=clock_timestamp() where id=p_id;
  insert into public.organization_audit(organization_id,actor_user_id,action,entity_id,request_id,safe_metadata)
    values(r.organization_id,actor,'ai.requested',r.lead_id,r.id,jsonb_build_object('action',r.action,'status',final,'code',code,'provider',r.provider,'model',r.model,
      'promptTokens',p_prompt,'outputTokens',p_out,'thoughtTokens',p_thought,'totalTokens',p_total));
  return final;
end; $$;

-- Reading re-checks authorization every time: same organization context, same person, current membership. Outputs are visible for 24 h. A
-- request whose lease ran out before it was closed is reported as uncertain (its unit stays consumed).
create function lf_ai_requests(p_org uuid,p_lead uuid,p_id uuid)
returns table(id uuid,action text,status text,code text,provider text,model text,output jsonb,created_at timestamptz,finished_at timestamptz)
language plpgsql security definer set search_path=pg_catalog as $$
declare actor text:=nullif(current_setting('app.user_id',true),'');
begin
  if actor is null or p_org::text is distinct from current_setting('app.organization_id',true)
     or not exists(select 1 from public.memberships m where m.organization_id=p_org and m.user_id=actor and m.revoked_at is null) then
    raise exception 'membership required' using errcode='42501';
  end if;
  return query select q.id,q.action,
      case when q.status in('reserved','sent') and q.lease_until<=clock_timestamp() then 'uncertain' else q.status end,
      case when q.status='reserved' and q.lease_until<=clock_timestamp() then 'AI_INTERRUPTED' when q.status='sent' and q.lease_until<=clock_timestamp() then 'AI_LEASE_EXPIRED' else q.error_code end,
      q.provider,q.model,case when q.status='completed' and q.output_expires_at>clock_timestamp() then q.output end,q.created_at,q.finished_at
    from public.ai_requests q
    where q.organization_id=p_org and q.lead_id=p_lead and q.user_id=actor and (p_id is null or q.id=p_id)
    order by q.created_at desc limit 20;
end; $$;

create function lf_ai_usage() returns table(day date,used integer,day_limit integer) language plpgsql security definer set search_path=pg_catalog as $$
declare today date:=(clock_timestamp() at time zone 'UTC')::date;
begin
  if nullif(current_setting('app.user_id',true),'') is null then raise exception 'actor required' using errcode='42501'; end if;
  return query select today,coalesce((select u.used from public.ai_usage_days u where u.day=today),0),20;
end; $$;

revoke all on function lf_ai_reserve(uuid,uuid,text,uuid,text,text,text,text),lf_ai_mark_sent(uuid),lf_ai_release(uuid),
  lf_ai_finish(uuid,text,text,jsonb,integer,integer,integer,integer),lf_ai_requests(uuid,uuid,uuid),lf_ai_usage() from public;
commit;
