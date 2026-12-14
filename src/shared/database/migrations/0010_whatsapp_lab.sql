-- LF-037. Disposable lab only; use the guarded migration runner.
begin;
-- Cuentas externas sintéticas (equivalente a WABA). Una cuenta pertenece a una sola organización en C (contrato §4).
create table wa_lab_accounts(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  external_account_id text not null unique check(external_account_id ~ '^[0-9]{1,32}$'),
  business_portfolio_id text not null check(business_portfolio_id ~ '^[0-9]{1,32}$'),
  created_at timestamptz(3) not null default clock_timestamp(),
  unique(organization_id,id)
);

-- Canales: un número externo por canal, por cuenta y por organización. epoch sube en cada revocación/reconexión.
create table wa_lab_channels(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  account_id uuid not null,
  phone_number_id text not null unique check(phone_number_id ~ '^[0-9]{1,32}$'),
  display_label text not null check(char_length(display_label) between 1 and 64),   -- número enmascarado sintético
  state text not null default 'ready' check(state in('ready','reconnect_required','disconnected')),
  epoch integer not null default 1 check(epoch>=1),
  in_flight_attempt_id uuid,                                                          -- exclusión de vuelo (§6)
  simulated boolean not null default true check(simulated),
  created_at timestamptz(3) not null default clock_timestamp(),
  unique(organization_id,id),
  foreign key(organization_id,account_id) references wa_lab_accounts(organization_id,id)
);

create table wa_lab_publication_counters(
  organization_id uuid primary key references organizations(id),
  value bigint not null default 0 check(value>=0)
);

create table wa_lab_contacts(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  display_name text check(display_name is null or char_length(display_name) between 1 and 256),
  identity_state text not null default 'ready' check(identity_state in('ready','pending','conflict')),
  created_at timestamptz(3) not null default clock_timestamp(),
  unique(organization_id,id)
);

-- Alias BSUID por organización y portafolio (contrato §4). wa_id y parent_user_id nunca son clave ni autorización.
create table wa_lab_contact_aliases(
  organization_id uuid not null,
  business_portfolio_id text not null,
  bsuid text not null check(bsuid ~ '^[A-Z]{2}\.[0-9A-Za-z]{1,128}$'),
  contact_id uuid not null,
  wa_id text check(wa_id is null or wa_id ~ '^[0-9]{6,20}$'),
  parent_user_id text check(parent_user_id is null or parent_user_id ~ '^[A-Z]{2}\.ENT\.[0-9A-Za-z]{1,128}$'),
  state text not null default 'active' check(state in('active','superseded','conflict')),
  superseded_by text,                                   -- bsuid nuevo tras user_changed_number / user_changed_user_id
  created_at timestamptz(3) not null default clock_timestamp(),
  primary key(organization_id,business_portfolio_id,bsuid),
  foreign key(organization_id,contact_id) references wa_lab_contacts(organization_id,id)
);

-- Una conversación por canal y contacto.
create table wa_lab_conversations(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  channel_id uuid not null,
  contact_id uuid not null,
  last_inbound_event_at timestamptz(3),                 -- solo mensajes entrantes de usuario validados (contrato §7)
  outcome_review_required boolean not null default false,
  publication_seq bigint,                               -- null hasta la fase de publicación de su transacción
  created_at timestamptz(3) not null default clock_timestamp(),
  unique(organization_id,id),
  unique(channel_id,contact_id),
  foreign key(organization_id,channel_id) references wa_lab_channels(organization_id,id),
  foreign key(organization_id,contact_id) references wa_lab_contacts(organization_id,id)
);
create index wa_lab_conversations_page_idx on wa_lab_conversations(organization_id,created_at desc,id desc);

-- Intentos salientes. id es el attempt_id que viaja en biz_opaque_callback_data.
create table wa_lab_outbound_attempts(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  actor_id text not null,
  idempotency_key uuid not null,
  request_hash text not null check(request_hash ~ '^[0-9a-f]{64}$'),   -- sha256 de (v1.3, conversationId, texto exacto)
  contract_version text not null check(contract_version='v1.3'),
  conversation_id uuid not null,
  channel_id uuid not null,
  channel_epoch integer not null,
  business_portfolio_id text not null,
  bsuid text not null check(bsuid ~ '^[A-Z]{2}\.[0-9A-Za-z]{1,128}$'),
  text_body text not null check(char_length(text_body) between 1 and 4096),
  dispatch_state text not null check(dispatch_state in('prepared','attempting','accepted','rejected','unknown')),
  delivery_state text not null default 'none' check(delivery_state in('none','sent','delivered','read','failed')),
  delivery_conflict boolean not null default false,
  wamid text check(wamid is null or char_length(wamid) between 1 and 256),
  error_code text check(error_code is null or error_code ~ '^[A-Z_]{3,40}$'),
  usage_day date,                                        -- bucket original; fijado al registrar inicio
  started_at timestamptz(3),
  completion_token_hash text unique check(completion_token_hash is null or completion_token_hash ~ '^[0-9a-f]{64}$'),
  completion_token_epoch integer check(completion_token_epoch is null or completion_token_epoch>=1),
  completion_consumed_at timestamptz(3),                 -- un solo registro del dispatcher por inicio
  finished_at timestamptz(3),
  observation_expires_at timestamptz(3),                 -- started_at + 7 días cuando dispatch_state='unknown'
  reviewed_at timestamptz(3), reviewed_by text,          -- revisión humana por arnés (contrato §6)
  created_at timestamptz(3) not null default clock_timestamp(),
  unique(organization_id,id),
  unique(organization_id,actor_id,idempotency_key),
  unique(channel_id,wamid),
  foreign key(organization_id,conversation_id) references wa_lab_conversations(organization_id,id),
  foreign key(organization_id,channel_id) references wa_lab_channels(organization_id,id),
  foreign key(organization_id,actor_id) references memberships(organization_id,user_id),
  check(dispatch_state<>'prepared' or started_at is null),                       -- un rechazo en lf_wa_start puede no tener inicio
  check(dispatch_state not in('attempting','accepted','unknown') or started_at is not null),
  check((started_at is null)=(completion_token_hash is null)),
  check((completion_token_hash is null)=(completion_token_epoch is null)),
  check(completion_token_epoch is null or completion_token_epoch=channel_epoch),
  check(completion_consumed_at is null or completion_token_hash is not null),
  check(dispatch_state<>'rejected' or
    ((started_at is null and delivery_state='none') or (started_at is not null and delivery_state='failed'))),
  check((dispatch_state='unknown')=(observation_expires_at is not null)),
  check((reviewed_at is null)=(reviewed_by is null))
);
create index wa_lab_attempts_pair_idx on wa_lab_outbound_attempts(channel_id,bsuid,started_at desc) where started_at is not null;
create index wa_lab_attempts_unknown_idx on wa_lab_outbound_attempts(conversation_id) where dispatch_state='unknown' and reviewed_at is null;
alter table wa_lab_channels add foreign key(organization_id,in_flight_attempt_id) references wa_lab_outbound_attempts(organization_id,id) deferrable initially deferred;

-- Mensajes visibles (entrantes y salientes).
create table wa_lab_messages(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  conversation_id uuid not null,
  channel_id uuid not null,
  direction text not null check(direction in('inbound','outbound')),
  origin text not null check(origin in('simulated','provider_inbound','business_app_echo')),
  type text not null check(type in('text','unsupported')),
  wamid text check(wamid is null or char_length(wamid) between 1 and 256),
  text_body text check(text_body is null or char_length(text_body) between 1 and 4096),
  attempt_id uuid,
  event_at timestamptz(3) not null,
  recorded_at timestamptz(3) not null default clock_timestamp(),
  publication_seq bigint,
  unique(organization_id,id),
  unique(channel_id,wamid),
  unique(organization_id,attempt_id),                    -- un solo mensaje por intento; null permite múltiples entrantes
  foreign key(organization_id,conversation_id) references wa_lab_conversations(organization_id,id),
  foreign key(organization_id,attempt_id) references wa_lab_outbound_attempts(organization_id,id),
  check((type='unsupported')=(text_body is null)),
  check((direction='outbound' and origin='simulated')=(attempt_id is not null)),
  check((origin='provider_inbound' and direction='inbound') or (origin='business_app_echo' and direction='outbound') or origin='simulated')
);
create index wa_lab_messages_page_idx on wa_lab_messages(organization_id,conversation_id,recorded_at desc,id desc);

-- Evidencia de estados correlacionados. Varias variantes del mismo estado se conservan; la proyección vive en el intento.
create table wa_lab_status_events(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  channel_id uuid not null,
  attempt_id uuid not null,
  wamid text not null,
  status text not null check(status in('sent','delivered','read','failed')),
  event_at timestamptz(3) not null,
  evidence_digest text not null check(evidence_digest ~ '^[0-9a-f]{64}$'),
  error_codes integer[],
  recorded_at timestamptz(3) not null default clock_timestamp(),
  unique(channel_id,wamid,status,evidence_digest),
  foreign key(organization_id,attempt_id) references wa_lab_outbound_attempts(organization_id,id)
);

-- Estados de una cuenta conocida sin correlación todavía (contrato §4, N1). No se publican en conversaciones.
create table wa_lab_orphan_status_events(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  account_id uuid not null,
  known_update_id uuid not null,                         -- evidencia normalizada; FK añadida después de crear la tabla
  wamid text not null,
  callback_attempt_id uuid,                              -- biz_opaque_callback_data si llegó y es UUID
  status text not null check(status in('sent','delivered','read','failed')),
  event_at timestamptz(3) not null,
  evidence_digest text not null check(evidence_digest ~ '^[0-9a-f]{64}$'),
  correlated_at timestamptz(3),
  recorded_at timestamptz(3) not null default clock_timestamp(),
  unique(account_id,wamid,status,evidence_digest),
  foreign key(organization_id,account_id) references wa_lab_accounts(organization_id,id)
);
create index wa_lab_orphans_open_idx on wa_lab_orphan_status_events(account_id,wamid) where correlated_at is null;

-- Conflictos de evidencia o identidad, sin contenido.
create table wa_lab_evidence_conflicts(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check(kind in('identity_conflict','correlation_conflict','delivery_conflict','association_changed')),
  subject_id uuid,
  evidence_digest text not null check(evidence_digest ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz(3) not null default clock_timestamp()
);

-- Recibos de sobres con alguna actualización de cuenta conocida. Solo metadatos del sobre, nunca cuerpo crudo.
create table wa_lab_inbound_envelopes(
  id uuid primary key default gen_random_uuid(),
  digest text not null unique check(digest ~ '^[0-9a-f]{64}$'),
  update_count integer not null check(update_count between 1 and 1000),
  received_at timestamptz(3) not null default clock_timestamp()
);

-- Solo evidencia normalizada permitida de cuentas conocidas; ninguna parte desconocida del sobre mixto.
create table wa_lab_known_updates(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  account_id uuid not null,
  envelope_id uuid not null references wa_lab_inbound_envelopes(id),
  update_index integer not null check(update_index between 0 and 999),
  kind text not null check(kind in('message','status','identity','account_update','unsupported')),
  payload jsonb not null check(jsonb_typeof(payload)='object' and octet_length(payload::text)<=3000000),
  unique(organization_id,id),
  unique(envelope_id,update_index),
  foreign key(organization_id,account_id) references wa_lab_accounts(organization_id,id)
);
alter table wa_lab_orphan_status_events add foreign key(organization_id,known_update_id)
  references wa_lab_known_updates(organization_id,id);

-- Eventos con fecha futura (> 5 min): sin efecto hasta reproceso explícito por arnés (contrato §6, N9).
create table wa_lab_deferred_events(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  known_update_id uuid not null,
  event_at timestamptz(3) not null,
  reprocessed_at timestamptz(3), reprocessed_by text,
  unique(known_update_id),
  foreign key(organization_id,known_update_id) references wa_lab_known_updates(organization_id,id)
);

-- Cuarentena de cuentas/números desconocidos: solo metadatos, acotada a 1000 filas (contrato §5.4).
create table wa_lab_unknown_quarantine(
  digest text primary key check(digest ~ '^[0-9a-f]{64}$'),
  kind text not null check(kind in('unknown_account','unknown_number')),
  received_at timestamptz(3) not null default clock_timestamp()
);
create table wa_lab_unknown_overflow(
  id boolean primary key default true check(id),
  dropped bigint not null default 0 check(dropped>=0)
);

-- Cuota C propuesta (D-004): 20 unidades por canal y día UTC.
create table wa_lab_usage_buckets(
  organization_id uuid not null,
  channel_id uuid not null,
  day date not null,
  used integer not null default 0 check(used between 0 and 20),
  primary key(channel_id,day),
  foreign key(organization_id,channel_id) references wa_lab_channels(organization_id,id)
);

-- Auditoría de metadatos: sin texto, teléfonos, BSUID, tokens ni payload.
create table wa_lab_audit(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  actor text not null check(char_length(actor) between 1 and 80),   -- user_id, 'receiver' o 'harness:<id>'
  event text not null check(event ~ '^wa\.[a-z_.]{3,60}$'),
  subject_id uuid,
  occurred_at timestamptz(3) not null default clock_timestamp()
);

create function lf_wa_access(p_org uuid) returns void language plpgsql security definer set search_path=pg_catalog as $$
begin
 if current_setting('app.organization_id',true) is distinct from p_org::text or public.lf_lock_membership(p_org) is null then raise exception 'NOT_FOUND' using errcode='P0002'; end if;
end $$;
create function lf_wa_lock(p_org uuid,p_channel uuid default null,p_conv uuid default null,p_attempt uuid default null) returns void language plpgsql security definer set search_path=pg_catalog as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('lf037-org:'||p_org,0));
 if p_channel is not null then perform 1 from public.wa_lab_channels where organization_id=p_org and id=p_channel for update; end if;
 if p_conv is not null then perform 1 from public.wa_lab_conversations where organization_id=p_org and id=p_conv for update; end if;
 if p_attempt is not null then perform 1 from public.wa_lab_outbound_attempts where organization_id=p_org and id=p_attempt for update; end if;
end $$;
create function lf_wa_audit(p_org uuid,p_event text,p_subject uuid,p_actor text) returns void language sql security definer set search_path=pg_catalog as $$
 insert into public.wa_lab_audit(organization_id,actor,event,subject_id) values(p_org,p_actor,p_event,p_subject)
$$;
create function lf_wa_publish(p_org uuid) returns void language plpgsql security definer set search_path=pg_catalog as $$
declare n bigint; top bigint;
begin
 select (select count(*) from public.wa_lab_conversations where organization_id=p_org and publication_seq is null)+(select count(*) from public.wa_lab_messages where organization_id=p_org and publication_seq is null) into n;
 if n=0 then return; end if;
 update public.wa_lab_publication_counters set value=value+n where organization_id=p_org returning value into top;
 if top is null then raise exception 'PUBLICATION_NOT_READY';end if;
 with pending as (select id,'c' k,created_at t from public.wa_lab_conversations where organization_id=p_org and publication_seq is null union all select id,'m',recorded_at from public.wa_lab_messages where organization_id=p_org and publication_seq is null), numbered as(select *,top-n+row_number() over(order by t,id,k) seq from pending), c as(update public.wa_lab_conversations x set publication_seq=z.seq from numbered z where z.k='c' and x.id=z.id returning x.id)
 update public.wa_lab_messages x set publication_seq=z.seq from numbered z where z.k='m' and x.id=z.id;
end $$;
create function lf_wa_attempt_view(a public.wa_lab_outbound_attempts) returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select jsonb_build_object('id',a.id,'dispatchState',a.dispatch_state,'deliveryState',a.delivery_state,'deliveryConflict',a.delivery_conflict,'observationExpired',a.dispatch_state='unknown' and a.observation_expires_at<=clock_timestamp(),'createdAt',a.created_at,'simulated',true)
$$;
create function lf_wa_conversation_view(c public.wa_lab_conversations) returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select jsonb_build_object('id',c.id,'channelId',c.channel_id,'contact',jsonb_build_object('id',t.id,'displayName',t.display_name,'identityState',t.identity_state),'createdAt',c.created_at,'windowExpiresAt',c.last_inbound_event_at+interval '24 hours','channelState',ch.state,'outcomeReviewRequired',c.outcome_review_required,'simulated',true) from public.wa_lab_contacts t join public.wa_lab_channels ch on ch.id=c.channel_id and ch.organization_id=c.organization_id where t.id=c.contact_id and t.organization_id=c.organization_id
$$;
create function lf_wa_message_view(m public.wa_lab_messages) returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 select jsonb_build_object('id',m.id,'conversationId',m.conversation_id,'direction',m.direction,'text',m.text_body,'type',m.type,'eventAt',m.event_at,'recordedAt',m.recorded_at,'attempt',(select public.lf_wa_attempt_view(a) from public.wa_lab_outbound_attempts a where a.id=m.attempt_id and a.organization_id=m.organization_id),'simulated',true)
$$;
create function lf_wa_quota(p_channel uuid) returns jsonb language sql stable security definer set search_path=pg_catalog as $$
 with today as materialized(select (clock_timestamp() at time zone 'UTC')::date d), usage as(select d,coalesce((select used from public.wa_lab_usage_buckets where channel_id=p_channel and day=d),0) n from today) select jsonb_build_object('dayUtc',d,'limit',20,'used',n,'remaining',20-n) from usage
$$;
create function lf_wa_conversations(p_org uuid,p_limit int,p_after_at timestamptz,p_after_id uuid,p_upper bigint) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
 perform public.lf_wa_access(p_org);
 if p_limit not between 1 and 50 then raise exception 'INVALID_INPUT';end if;
 with water as materialized(select coalesce(p_upper,value) n,clock_timestamp() now from public.wa_lab_publication_counters where organization_id=p_org), page as(select c.* from public.wa_lab_conversations c,water w where c.organization_id=p_org and c.publication_seq<=w.n and (p_after_at is null or (c.created_at,c.id)<(p_after_at,p_after_id)) order by c.created_at desc,c.id desc limit p_limit+1)
 select jsonb_build_object('upperSequence',coalesce((select n::text from water),'0'),'serverNow',clock_timestamp(),'items',coalesce((select jsonb_agg(jsonb_build_object('item',public.lf_wa_conversation_view(x),'at',x.created_at,'id',x.id) order by x.created_at desc,x.id desc) from page x),'[]'::jsonb)) into result;
 return result;
end $$;
create function lf_wa_messages(p_org uuid,p_conversation uuid,p_limit int,p_after_at timestamptz,p_after_id uuid,p_upper bigint) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;c public.wa_lab_conversations;
begin
 perform public.lf_wa_access(p_org);
 select * into c from public.wa_lab_conversations where organization_id=p_org and id=p_conversation;
 if not found then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 if p_limit not between 1 and 50 then raise exception 'INVALID_INPUT';end if;
 with water as materialized(select coalesce(p_upper,value) n from public.wa_lab_publication_counters where organization_id=p_org), page as(select m.* from public.wa_lab_messages m,water w where m.organization_id=p_org and m.conversation_id=p_conversation and m.publication_seq<=w.n and (p_after_at is null or (m.recorded_at,m.id)<(p_after_at,p_after_id)) order by m.recorded_at desc,m.id desc limit p_limit+1)
 select jsonb_build_object('upperSequence',(select n::text from water),'serverNow',clock_timestamp(),'conversation',public.lf_wa_conversation_view(c),'quota',public.lf_wa_quota(c.channel_id),'items',coalesce((select jsonb_agg(jsonb_build_object('item',public.lf_wa_message_view(x),'at',x.recorded_at,'id',x.id) order by x.recorded_at desc,x.id desc) from page x),'[]'::jsonb)) into result;
 return result;
end $$;
create function lf_wa_attempt(p_org uuid,p_attempt uuid) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare result jsonb;
begin
 perform public.lf_wa_access(p_org);
 select jsonb_build_object('message',public.lf_wa_message_view(m),'attempt',public.lf_wa_attempt_view(a),'quota',public.lf_wa_quota(a.channel_id)) into result from public.wa_lab_outbound_attempts a join public.wa_lab_messages m on m.organization_id=a.organization_id and m.attempt_id=a.id where a.organization_id=p_org and a.id=p_attempt and a.actor_id=current_setting('app.user_id',true);
 if result is null then raise exception 'NOT_FOUND' using errcode='P0002';end if;return result;
end $$;
create function lf_wa_condition(p_channel uuid,p_conv uuid) returns text language plpgsql security definer set search_path=pg_catalog as $$
declare c public.wa_lab_channels;v public.wa_lab_conversations;contact public.wa_lab_contacts;
begin
 select * into c from public.wa_lab_channels where id=p_channel;select * into v from public.wa_lab_conversations where id=p_conv;
 select * into contact from public.wa_lab_contacts where id=v.contact_id;
 if c.state='reconnect_required' then return 'RECONNECT_REQUIRED';end if;
 if c.state<>'ready' then return 'CHANNEL_NOT_READY';end if;
 if contact.identity_state<>'ready' or not exists(select 1 from public.wa_lab_contact_aliases a join public.wa_lab_accounts w on w.id=c.account_id where a.contact_id=contact.id and a.organization_id=c.organization_id and a.business_portfolio_id=w.business_portfolio_id and a.state='active') then return 'IDENTITY_NOT_READY';end if;
 if v.outcome_review_required then return 'OUTCOME_REVIEW_REQUIRED';end if;
 if v.last_inbound_event_at is null or clock_timestamp()>=v.last_inbound_event_at+interval '24 hours' then return 'MESSAGING_WINDOW_CLOSED';end if;
 if c.in_flight_attempt_id is not null then return 'CHANNEL_BUSY';end if;
 if exists(select 1 from public.wa_lab_outbound_attempts a where a.channel_id=p_channel and a.conversation_id=p_conv and a.started_at>clock_timestamp()-interval '6 seconds') then return 'PAIR_RATE_LIMITED';end if;
 if coalesce((select used from public.wa_lab_usage_buckets where channel_id=p_channel and day=(clock_timestamp() at time zone 'UTC')::date),0)>=20 then return 'LOCAL_QUOTA_EXCEEDED';end if;
 return null;
end $$;
create function lf_wa_denial(p_channel uuid,p_conv uuid,p_reason text) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare seconds int;
begin
 if p_reason='LOCAL_QUOTA_EXCEEDED' then seconds:=greatest(1,ceil(extract(epoch from (((clock_timestamp() at time zone 'UTC')::date+1)::timestamp at time zone 'UTC')-clock_timestamp()))::int);
 elsif p_reason='PAIR_RATE_LIMITED' then select greatest(1,ceil(extract(epoch from max(started_at)+interval '6 seconds'-clock_timestamp()))::int) into seconds from public.wa_lab_outbound_attempts where channel_id=p_channel and conversation_id=p_conv;
 elsif p_reason in('CHANNEL_BUSY','PROVIDER_RATE_LIMITED') then seconds:=6;end if;
 return jsonb_build_object('result',p_reason,'retryAfter',seconds);
end $$;
create function lf_wa_admit(p_org uuid,p_conversation uuid,p_key uuid,p_hash text,p_text text) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v public.wa_lab_conversations;c public.wa_lab_channels;a public.wa_lab_outbound_attempts;bs text;portfolio text;reason text;
begin
 perform public.lf_wa_access(p_org);
 select * into v from public.wa_lab_conversations where organization_id=p_org and id=p_conversation;
 if not found then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 perform public.lf_wa_lock(p_org,v.channel_id,v.id);
 select * into a from public.wa_lab_outbound_attempts where organization_id=p_org and actor_id=current_setting('app.user_id',true) and idempotency_key=p_key;
 if found then
  if a.request_hash<>p_hash or a.conversation_id<>p_conversation or a.text_body<>p_text then return jsonb_build_object('result','IDEMPOTENCY_CONFLICT');end if;
  return jsonb_build_object('result','replay','id',a.id);
 end if;
 if char_length(p_text) not between 1 and 4096 or p_hash !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_INPUT';end if;
 reason:=public.lf_wa_condition(v.channel_id,v.id);if reason is not null then return public.lf_wa_denial(v.channel_id,v.id,reason);end if;
 select * into c from public.wa_lab_channels where id=v.channel_id;
 select w.business_portfolio_id,x.bsuid into portfolio,bs from public.wa_lab_accounts w join public.wa_lab_contact_aliases x on x.business_portfolio_id=w.business_portfolio_id and x.organization_id=w.organization_id where w.id=c.account_id and x.contact_id=v.contact_id and x.state='active' order by x.created_at desc,x.bsuid limit 1;
 insert into public.wa_lab_outbound_attempts(organization_id,actor_id,idempotency_key,request_hash,contract_version,conversation_id,channel_id,channel_epoch,business_portfolio_id,bsuid,text_body,dispatch_state) values(p_org,current_setting('app.user_id'),p_key,p_hash,'v1.3',v.id,c.id,c.epoch,portfolio,bs,p_text,'prepared') returning * into a;
 insert into public.wa_lab_messages(organization_id,conversation_id,channel_id,direction,origin,type,text_body,attempt_id,event_at) values(p_org,v.id,c.id,'outbound','simulated','text',p_text,a.id,a.created_at);
 perform public.lf_wa_audit(p_org,'wa.prepared',a.id,a.actor_id);perform public.lf_wa_publish(p_org);
 return jsonb_build_object('result','new','id',a.id);
end $$;
create function lf_wa_start(p_attempt uuid) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a public.wa_lab_outbound_attempts;reason text;token text;usage_date date;
begin
 select * into a from public.wa_lab_outbound_attempts where id=p_attempt;
 if not found then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 perform public.lf_wa_access(a.organization_id);
 if a.actor_id<>current_setting('app.user_id',true) then raise exception 'NOT_FOUND' using errcode='P0002';end if;
 perform public.lf_wa_lock(a.organization_id,a.channel_id,a.conversation_id,a.id);
 select * into a from public.wa_lab_outbound_attempts where id=p_attempt;
 if a.dispatch_state<>'prepared' then return jsonb_build_object('result','already_started');end if;
 reason:=public.lf_wa_condition(a.channel_id,a.conversation_id);
 if (select epoch from public.wa_lab_channels where id=a.channel_id)<>a.channel_epoch or not exists(select 1 from public.wa_lab_contact_aliases x join public.wa_lab_conversations v on v.contact_id=x.contact_id and v.organization_id=x.organization_id where v.id=a.conversation_id and x.business_portfolio_id=a.business_portfolio_id and x.bsuid=a.bsuid and x.state='active') then reason:='RECONNECT_REQUIRED';end if;
 if reason is not null then
  update public.wa_lab_outbound_attempts set dispatch_state='rejected',delivery_state='none',error_code=reason,finished_at=clock_timestamp() where id=a.id;
  perform public.lf_wa_audit(a.organization_id,'wa.start_rejected',a.id,a.actor_id);return public.lf_wa_denial(a.channel_id,a.conversation_id,reason);
 end if;
 usage_date:=(clock_timestamp() at time zone 'UTC')::date;
 insert into public.wa_lab_usage_buckets(organization_id,channel_id,day,used) values(a.organization_id,a.channel_id,usage_date,1) on conflict(channel_id,day) do update set used=public.wa_lab_usage_buckets.used+1;
 if usage_date<>(clock_timestamp() at time zone 'UTC')::date then raise exception 'RESULT_NOT_CONFIRMED';end if;
 -- Core PostgreSQL only: SHA-256 of two independently random UUIDv4 values (244 random input bits), 32-byte capability.
 token:=encode(sha256(uuid_send(gen_random_uuid())||uuid_send(gen_random_uuid())),'hex');
 update public.wa_lab_outbound_attempts set dispatch_state='attempting',started_at=clock_timestamp(),usage_day=usage_date,completion_token_hash=encode(sha256(convert_to(token,'UTF8')),'hex'),completion_token_epoch=channel_epoch where id=a.id and clock_timestamp()<(select last_inbound_event_at+interval '24 hours' from public.wa_lab_conversations where id=a.conversation_id);
 if not found then raise exception 'MESSAGING_WINDOW_CLOSED' using errcode='P0001';end if;
 update public.wa_lab_channels set in_flight_attempt_id=a.id where id=a.channel_id;
 perform public.lf_wa_audit(a.organization_id,'wa.started',a.id,a.actor_id);
 return jsonb_build_object('result','started_now','token',token,'id',a.id,'recipient',a.bsuid,'callback',a.id::text);
end $$;
create function lf_wa_recompute_review(p_conv uuid) returns void language sql security definer set search_path=pg_catalog as $$
 update public.wa_lab_conversations set outcome_review_required=exists(select 1 from public.wa_lab_outbound_attempts where conversation_id=p_conv and dispatch_state='unknown' and reviewed_at is null) where id=p_conv
$$;
create function lf_wa_project(p_attempt uuid) returns void language plpgsql security definer set search_path=pg_catalog as $$
declare a public.wa_lab_outbound_attempts;positive text;pt timestamptz;ft timestamptz;sent_at timestamptz;d text;conflict boolean:=false;
begin
 select * into a from public.wa_lab_outbound_attempts where id=p_attempt;
 if a.started_at is null then return;end if;
 select status,event_at into positive,pt from public.wa_lab_status_events where attempt_id=a.id and status in('read','delivered') order by case status when 'read' then 2 else 1 end desc,event_at desc limit 1;
 select max(event_at) into ft from public.wa_lab_status_events where attempt_id=a.id and status='failed';
 select max(event_at) into sent_at from public.wa_lab_status_events where attempt_id=a.id and status='sent';
 if positive is not null then d:=positive;conflict:=ft is not null and exists(select 1 from public.wa_lab_status_events where attempt_id=a.id and status in('delivered','read') and event_at<=ft);
 elsif ft is not null and (sent_at is null or ft>=sent_at) then d:='failed';conflict:=ft=sent_at;
 elsif sent_at is not null then d:='sent';end if;
 if d is null then return;end if;
 update public.wa_lab_outbound_attempts set dispatch_state='accepted',delivery_state=d,delivery_conflict=delivery_conflict or coalesce(conflict,false),observation_expires_at=null,wamid=coalesce(wamid,(select wamid from public.wa_lab_status_events where attempt_id=a.id order by recorded_at limit 1)) where id=a.id;
 update public.wa_lab_messages set wamid=(select wamid from public.wa_lab_outbound_attempts where id=a.id) where attempt_id=a.id;
 update public.wa_lab_channels set in_flight_attempt_id=null where id=a.channel_id and in_flight_attempt_id=a.id;
 perform public.lf_wa_recompute_review(a.conversation_id);
end $$;
create function lf_wa_complete(p_attempt uuid,p_token text,p_outcome text,p_wamid text,p_error text) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare a public.wa_lab_outbound_attempts;o public.wa_lab_orphan_status_events;
begin
 select * into a from public.wa_lab_outbound_attempts where id=p_attempt;
 if not found then raise exception 'COMPLETION_NOT_AUTHORIZED';end if;
 perform public.lf_wa_lock(a.organization_id,a.channel_id,a.conversation_id,a.id);
 select * into a from public.wa_lab_outbound_attempts where id=p_attempt;
 if p_token is null or p_token !~ '^[0-9a-f]{64}$' or a.started_at is null or a.completion_token_hash is distinct from encode(sha256(convert_to(p_token,'UTF8')),'hex') or a.completion_token_epoch<>a.channel_epoch then raise exception 'COMPLETION_NOT_AUTHORIZED';end if;
 if a.completion_consumed_at is not null then raise exception 'COMPLETION_ALREADY_RECORDED';end if;
 if p_outcome not in('accepted','rejected','unknown') or (p_outcome='accepted' and (p_wamid is null or length(p_wamid)>256)) or (p_error is not null and p_error !~ '^[A-Z_]{3,40}$') then raise exception 'INVALID_INPUT';end if;
 update public.wa_lab_outbound_attempts set completion_consumed_at=clock_timestamp() where id=a.id;
 if p_outcome='accepted' then
  if (a.wamid is not null and a.wamid<>p_wamid) or exists(select 1 from public.wa_lab_outbound_attempts where channel_id=a.channel_id and wamid=p_wamid and id<>a.id) then raise exception 'CORRELATION_CONFLICT';end if;
  update public.wa_lab_outbound_attempts set dispatch_state='accepted',wamid=p_wamid,observation_expires_at=null,finished_at=clock_timestamp() where id=a.id;
  update public.wa_lab_messages set wamid=p_wamid where attempt_id=a.id;
 elsif a.dispatch_state in('attempting','unknown') and not exists(select 1 from public.wa_lab_status_events where attempt_id=a.id) then
  update public.wa_lab_outbound_attempts set dispatch_state=p_outcome,delivery_state=case when p_outcome='rejected' then 'failed' else delivery_state end,error_code=p_error,finished_at=clock_timestamp(),observation_expires_at=case when p_outcome='unknown' then started_at+interval '7 days' end where id=a.id;
 end if;
 update public.wa_lab_channels set in_flight_attempt_id=null where id=a.channel_id and in_flight_attempt_id=a.id;
 for o in select x.* from public.wa_lab_orphan_status_events x join public.wa_lab_channels c on c.account_id=x.account_id where c.id=a.channel_id and x.wamid=p_wamid and x.correlated_at is null loop
  if (o.callback_attempt_id is not null and o.callback_attempt_id<>a.id) or exists(select 1 from public.wa_lab_known_updates k join public.wa_lab_channels c on c.id=a.channel_id where k.id=o.known_update_id and ((k.payload->>'recipient' is not null and k.payload->>'recipient'<>a.bsuid) or (k.payload->>'phone' is not null and k.payload->>'phone'<>c.phone_number_id))) then
   insert into public.wa_lab_evidence_conflicts(organization_id,kind,subject_id,evidence_digest) values(a.organization_id,'correlation_conflict',a.id,o.evidence_digest);
  else
   insert into public.wa_lab_status_events(organization_id,channel_id,attempt_id,wamid,status,event_at,evidence_digest) values(a.organization_id,a.channel_id,a.id,p_wamid,o.status,o.event_at,o.evidence_digest) on conflict do nothing;
  end if;
  update public.wa_lab_orphan_status_events set correlated_at=clock_timestamp() where id=o.id;
 end loop;
 perform public.lf_wa_project(a.id);perform public.lf_wa_recompute_review(a.conversation_id);perform public.lf_wa_audit(a.organization_id,'wa.result',a.id,'dispatcher');
 select * into a from public.wa_lab_outbound_attempts where id=a.id;
 return jsonb_build_object('attemptId',a.id,'dispatchState',a.dispatch_state,'deliveryState',a.delivery_state);
end $$;
create function lf_wa_finish_dispatch(p_attempt uuid,p_completion_token text,p_outcome text,p_wamid text,p_error text) returns jsonb language sql security definer set search_path=pg_catalog as $$ select public.lf_wa_complete(p_attempt,p_completion_token,p_outcome,p_wamid,p_error) $$;
create function lf_wa_mark_unknown(p_attempt uuid,p_completion_token text) returns jsonb language sql security definer set search_path=pg_catalog as $$ select public.lf_wa_complete(p_attempt,p_completion_token,'unknown',null,null) $$;

create function lf_wa_resolve(u jsonb) returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare account public.wa_lab_accounts;channel uuid;matches int;
begin
 select * into account from public.wa_lab_accounts where external_account_id=u->>'account';
 if not found then return jsonb_build_object('unknown',true);end if;
 if u->>'phone' is not null then select id into channel from public.wa_lab_channels where account_id=account.id and phone_number_id=u->>'phone';end if;
 if channel is null and u->>'kind'='status' then
  select count(*),min(a.channel_id::text)::uuid into matches,channel from public.wa_lab_outbound_attempts a join public.wa_lab_channels c on c.id=a.channel_id where c.account_id=account.id and ((u->>'callback' is not null and a.id::text=u->>'callback') or (a.wamid is not null and a.wamid=u->>'id'));
  if matches>1 then return jsonb_build_object('org',account.organization_id,'accountId',account.id,'conflict',true);end if;
 end if;
 if channel is null and u->>'phone' is not null then return jsonb_build_object('unknown',true);end if;
 return jsonb_build_object('org',account.organization_id,'accountId',account.id,'channel',channel);
end $$;
create function lf_wa_apply_update(p_known uuid) returns void language plpgsql security definer set search_path=pg_catalog as $$
declare k public.wa_lab_known_updates;u jsonb;r jsonb;org uuid;account public.wa_lab_accounts;channel uuid;contact uuid;v uuid;old_contact uuid;other uuid;a public.wa_lab_outbound_attempts;t timestamptz;dg text;bs text;
begin
 select * into k from public.wa_lab_known_updates where id=p_known;u:=k.payload;r:=public.lf_wa_resolve(u);org:=k.organization_id;
 if r->>'org' is distinct from org::text or r->>'accountId' is distinct from k.account_id::text then raise exception 'ASSOCIATION_CHANGED';end if;
 select * into account from public.wa_lab_accounts where id=k.account_id;
 channel:=(r->>'channel')::uuid;t:=to_timestamp((u->>'timestamp')::double precision);dg:=encode(sha256(convert_to(u::text,'UTF8')),'hex');
 if r->>'conflict'='true' then insert into public.wa_lab_evidence_conflicts(organization_id,kind,evidence_digest) values(org,'correlation_conflict',dg);return;end if;
 if u->>'kind'='account_update' then
  if u->>'event'='PARTNER_REMOVED' then
   update public.wa_lab_channels set state='reconnect_required',epoch=epoch+1 where account_id=k.account_id and (channel is null or id=channel) and state<>'reconnect_required';
   update public.wa_lab_outbound_attempts x set dispatch_state='rejected',delivery_state='none',error_code='RECONNECT_REQUIRED',finished_at=clock_timestamp() from public.wa_lab_channels c where x.channel_id=c.id and c.account_id=k.account_id and x.dispatch_state='prepared';
  end if;return;
 end if;
 if u->>'kind'='status' then
  if channel is not null then
   select * into a from public.wa_lab_outbound_attempts where channel_id=channel and ((u->>'callback' is not null and id::text=u->>'callback') or wamid=u->>'id') order by id limit 1;
  end if;
  if a.id is null then
   insert into public.wa_lab_orphan_status_events(organization_id,account_id,known_update_id,wamid,callback_attempt_id,status,event_at,evidence_digest) values(org,k.account_id,k.id,u->>'id',nullif(u->>'callback','')::uuid,u->>'status',t,dg) on conflict do nothing;return;
  end if;
  if a.started_at is null or (u->>'callback' is not null and u->>'callback'<>a.id::text) or (a.wamid is not null and a.wamid<>u->>'id') or (u->>'recipient' is not null and u->>'recipient'<>a.bsuid) or exists(select 1 from public.wa_lab_outbound_attempts where channel_id=channel and wamid=u->>'id' and id<>a.id) then
   insert into public.wa_lab_evidence_conflicts(organization_id,kind,subject_id,evidence_digest) values(org,'correlation_conflict',a.id,dg);return;
  end if;
  insert into public.wa_lab_status_events(organization_id,channel_id,attempt_id,wamid,status,event_at,evidence_digest,error_codes) values(org,channel,a.id,u->>'id',u->>'status',t,dg,array(select jsonb_array_elements_text(coalesce(u->'errorCodes','[]'))::integer)) on conflict do nothing;
  perform public.lf_wa_project(a.id);return;
 end if;
 if channel is null then return;end if;
 bs:=u->>'bsuid';
 if bs is null then
  -- No fabricated alias or phone-based merge. A visible, isolated pending contact for this known message.
  if u->>'kind' in('message','unsupported') and u->>'id' is not null then
   if exists(select 1 from public.wa_lab_messages where channel_id=channel and wamid=u->>'id') then return;end if;
   insert into public.wa_lab_contacts(organization_id,display_name,identity_state) values(org,nullif(u->>'name',''),'pending') returning id into contact;
   insert into public.wa_lab_conversations(organization_id,channel_id,contact_id) values(org,channel,contact) returning id into v;
   insert into public.wa_lab_messages(organization_id,conversation_id,channel_id,direction,origin,type,wamid,text_body,event_at) values(org,v,channel,'inbound','provider_inbound',case when u->>'kind'='message' then 'text' else 'unsupported' end,u->>'id',case when u->>'kind'='message' then u->>'text' end,t);
  end if;
  perform public.lf_wa_audit(org,'wa.identity_pending',channel,'receiver');return;
 end if;
 select contact_id into contact from public.wa_lab_contact_aliases where organization_id=org and business_portfolio_id=account.business_portfolio_id and bsuid=bs;
 if u->>'kind'='identity' then
  select contact_id into old_contact from public.wa_lab_contact_aliases where organization_id=org and business_portfolio_id=account.business_portfolio_id and bsuid=u->>'previous';
  if old_contact is null or (contact is not null and contact<>old_contact) then
   update public.wa_lab_contacts set identity_state='conflict' where id in(contact,old_contact);
   insert into public.wa_lab_evidence_conflicts(organization_id,kind,subject_id,evidence_digest) values(org,'identity_conflict',coalesce(contact,old_contact),dg);return;
  end if;
  insert into public.wa_lab_contact_aliases(organization_id,business_portfolio_id,bsuid,contact_id) values(org,account.business_portfolio_id,bs,old_contact) on conflict do nothing;
  update public.wa_lab_contact_aliases set state='superseded',superseded_by=bs where organization_id=org and business_portfolio_id=account.business_portfolio_id and bsuid=u->>'previous' and bsuid<>bs;
  return;
 end if;
 if contact is null then
  insert into public.wa_lab_contacts(organization_id,display_name) values(org,nullif(u->>'name','')) returning id into contact;
  insert into public.wa_lab_contact_aliases(organization_id,business_portfolio_id,bsuid,contact_id,parent_user_id,wa_id) values(org,account.business_portfolio_id,bs,contact,u->>'parent',u->>'waId');
 end if;
 insert into public.wa_lab_conversations(organization_id,channel_id,contact_id) values(org,channel,contact) on conflict(channel_id,contact_id) do nothing;
 select id into v from public.wa_lab_conversations where channel_id=channel and contact_id=contact;
 insert into public.wa_lab_messages(organization_id,conversation_id,channel_id,direction,origin,type,wamid,text_body,event_at) values(org,v,channel,case when u->>'event'='business_app_echo' then 'outbound' else 'inbound' end,case when u->>'event'='business_app_echo' then 'business_app_echo' else 'provider_inbound' end,case when u->>'kind'='message' then 'text' else 'unsupported' end,u->>'id',case when u->>'kind'='message' then u->>'text' end,t) on conflict(channel_id,wamid) do nothing;
 if found and u->>'kind'='message' then update public.wa_lab_conversations set last_inbound_event_at=greatest(coalesce(last_inbound_event_at,t),t) where id=v;end if;
end $$;
create function lf_wa_receive(p_digest text,p_updates jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare u jsonb;r jsonb;plan jsonb:='[]';orgs uuid[];org uuid;ch public.wa_lab_channels;v public.wa_lab_conversations;a public.wa_lab_outbound_attempts;envelope uuid;k uuid;i int:=0;unknowns boolean:=false;known int:=0;t timestamptz;
begin
 if p_digest !~ '^[0-9a-f]{64}$' or jsonb_typeof(p_updates)<>'array' or jsonb_array_length(p_updates) not between 1 and 1000 or octet_length(p_updates::text)>6000000 then raise exception 'INVALID_INPUT';end if;
 -- Serialize identical envelopes, not unrelated organizations. All business locks below remain globally ordered.
 perform pg_advisory_xact_lock(hashtextextended('lf037-envelope:'||p_digest,0));
 if exists(select 1 from public.wa_lab_inbound_envelopes where digest=p_digest) or exists(select 1 from public.wa_lab_unknown_quarantine where digest=p_digest) then return jsonb_build_object('result','duplicate');end if;
 for u in select * from jsonb_array_elements(p_updates) loop
  if u->>'timestamp' !~ '^[0-9]{1,12}$' or u->>'kind' not in('message','status','identity','account_update','unsupported') then raise exception 'INVALID_INPUT';end if;
  -- A repeated allowlist in the privileged boundary; no caller-supplied organization or arbitrary extension is persisted.
  u:=jsonb_strip_nulls(jsonb_build_object('account',u->>'account','phone',u->>'phone','kind',u->>'kind','id',u->>'id','timestamp',u->>'timestamp','bsuid',u->>'bsuid','previous',u->>'previous','parent',u->>'parent','waId',u->>'waId','name',u->>'name','text',u->>'text','status',u->>'status','callback',u->>'callback','recipient',u->>'recipient','event',u->>'event','errorCodes',u->'errorCodes'));
  r:=public.lf_wa_resolve(u);plan:=plan||jsonb_build_array(jsonb_build_object('update',u,'resolution',r));
  if r->>'unknown'='true' then unknowns:=true;else known:=known+1;end if;
 end loop;
 if unknowns then perform pg_advisory_xact_lock(260038);end if;
 select array_agg(x order by x) into orgs from(select distinct ((p->'resolution')->>'org')::uuid x from jsonb_array_elements(plan) p where (p->'resolution')->>'org' is not null) t;
 foreach org in array coalesce(orgs,array[]::uuid[]) loop perform pg_advisory_xact_lock(hashtextextended('lf037-org:'||org,0));end loop;
 perform 1 from public.wa_lab_channels where organization_id=any(coalesce(orgs,array[]::uuid[])) order by organization_id,id for update;
 perform 1 from public.wa_lab_conversations where organization_id=any(coalesce(orgs,array[]::uuid[])) order by organization_id,id for update;
 perform 1 from public.wa_lab_outbound_attempts where organization_id=any(coalesce(orgs,array[]::uuid[])) order by organization_id,id for update;
 for r in select * from jsonb_array_elements(plan) loop
  u:=r->'update';if public.lf_wa_resolve(u) is distinct from r->'resolution' then raise exception 'ASSOCIATION_CHANGED';end if;
 end loop;
 if unknowns then
  if (select count(*) from public.wa_lab_unknown_quarantine)<1000 then insert into public.wa_lab_unknown_quarantine(digest,kind) values(p_digest,'unknown_account') on conflict do nothing;
  else update public.wa_lab_unknown_overflow set dropped=dropped+1;end if;
 end if;
 if known>0 then insert into public.wa_lab_inbound_envelopes(digest,update_count) values(p_digest,jsonb_array_length(p_updates)) returning id into envelope;end if;
 for r in select * from jsonb_array_elements(plan) loop
  u:=r->'update';r:=r->'resolution';
  if r->>'unknown' is distinct from 'true' then
   org:=(r->>'org')::uuid;
   insert into public.wa_lab_known_updates(organization_id,account_id,envelope_id,update_index,kind,payload) values(org,(r->>'accountId')::uuid,envelope,i,u->>'kind',u) returning id into k;
   t:=to_timestamp((u->>'timestamp')::double precision);
   if t>clock_timestamp()+interval '5 minutes' then insert into public.wa_lab_deferred_events(organization_id,known_update_id,event_at) values(org,k,t);
   else perform public.lf_wa_apply_update(k);end if;
  end if;i:=i+1;
 end loop;
 foreach org in array coalesce(orgs,array[]::uuid[]) loop perform public.lf_wa_publish(org);end loop;
 return jsonb_build_object('result','accepted');
end $$;
create function lf_wa_lab_register_account(p_org uuid,p_external text,p_portfolio text) returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare id uuid;
begin
 perform public.lf_wa_lock(p_org);insert into public.wa_lab_accounts(organization_id,external_account_id,business_portfolio_id) values(p_org,p_external,p_portfolio) returning wa_lab_accounts.id into id;
 insert into public.wa_lab_publication_counters(organization_id) values(p_org) on conflict do nothing;return id;
end $$;
create function lf_wa_lab_register_channel(p_org uuid,p_account uuid,p_phone text) returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare id uuid;
begin perform public.lf_wa_lock(p_org);insert into public.wa_lab_channels(organization_id,account_id,phone_number_id,display_label) values(p_org,p_account,p_phone,'Número sintético ••••') returning wa_lab_channels.id into id;return id;end $$;
create function lf_wa_lab_abandon_prepared(p_attempt uuid,p_reviewer text) returns void language plpgsql security definer set search_path=pg_catalog as $$
declare a public.wa_lab_outbound_attempts;
begin
 select * into a from public.wa_lab_outbound_attempts where id=p_attempt;if not found then raise exception 'NOT_FOUND';end if;
 perform public.lf_wa_lock(a.organization_id,a.channel_id,a.conversation_id,a.id);select * into a from public.wa_lab_outbound_attempts where id=p_attempt;
 if a.dispatch_state='rejected' and a.error_code='ABANDONED' then return;end if;
 if a.dispatch_state<>'prepared' or a.started_at is not null or a.completion_token_hash is not null or exists(select 1 from public.wa_lab_channels where in_flight_attempt_id=a.id) then raise exception 'ALREADY_STARTED';end if;
 update public.wa_lab_outbound_attempts set dispatch_state='rejected',delivery_state='none',error_code='ABANDONED',finished_at=clock_timestamp() where id=a.id;
 perform public.lf_wa_audit(a.organization_id,'wa.abandoned',a.id,'harness:'||p_reviewer);
end $$;
create function lf_wa_lab_review_unknown(p_attempt uuid,p_reviewer text) returns void language plpgsql security definer set search_path=pg_catalog as $$
declare a public.wa_lab_outbound_attempts;
begin
 select * into a from public.wa_lab_outbound_attempts where id=p_attempt;perform public.lf_wa_lock(a.organization_id,a.channel_id,a.conversation_id,a.id);
 update public.wa_lab_outbound_attempts set reviewed_at=coalesce(reviewed_at,clock_timestamp()),reviewed_by=coalesce(reviewed_by,p_reviewer) where id=a.id and dispatch_state='unknown';
 perform public.lf_wa_recompute_review(a.conversation_id);perform public.lf_wa_audit(a.organization_id,'wa.reviewed',a.id,'harness:'||p_reviewer);
end $$;
create function lf_wa_lab_reconcile_in_flight(p_channel uuid,p_reviewer text) returns void language plpgsql security definer set search_path=pg_catalog as $$
declare c public.wa_lab_channels;a public.wa_lab_outbound_attempts;
begin
 select * into c from public.wa_lab_channels where id=p_channel;select * into a from public.wa_lab_outbound_attempts where id=c.in_flight_attempt_id;
 if a.id is null then return;end if;perform public.lf_wa_lock(c.organization_id,c.id,a.conversation_id,a.id);
 select * into a from public.wa_lab_outbound_attempts where id=a.id;
 if a.dispatch_state='attempting' then update public.wa_lab_outbound_attempts set dispatch_state='unknown',observation_expires_at=started_at+interval '7 days' where id=a.id;end if;
 update public.wa_lab_channels set in_flight_attempt_id=null where id=c.id and in_flight_attempt_id=a.id;
 perform public.lf_wa_recompute_review(a.conversation_id);perform public.lf_wa_audit(c.organization_id,'wa.reconciled',a.id,'harness:'||p_reviewer);
end $$;
create function lf_wa_lab_reprocess_deferred(p_event uuid,p_reviewer text) returns void language plpgsql security definer set search_path=pg_catalog as $$
declare d public.wa_lab_deferred_events;
begin
 select * into d from public.wa_lab_deferred_events where id=p_event;
 if d.id is null or d.reprocessed_at is not null then return;end if;
 perform public.lf_wa_lock(d.organization_id);
 if d.event_at>clock_timestamp()+interval '5 minutes' then raise exception 'EVENT_STILL_FUTURE';end if;
 perform public.lf_wa_apply_update(d.known_update_id);update public.wa_lab_deferred_events set reprocessed_at=clock_timestamp(),reprocessed_by=p_reviewer where id=d.id;
 perform public.lf_wa_audit(d.organization_id,'wa.reprocessed',d.id,'harness:'||p_reviewer);perform public.lf_wa_publish(d.organization_id);
end $$;
create function lf_wa_lab_inject_status(p_attempt uuid,p_status text,p_at timestamptz,p_wamid text) returns void language plpgsql security definer set search_path=pg_catalog as $$
declare a public.wa_lab_outbound_attempts;
begin
 select * into a from public.wa_lab_outbound_attempts where id=p_attempt;perform public.lf_wa_lock(a.organization_id,a.channel_id,a.conversation_id,a.id);
 if a.started_at is null then raise exception 'NOT_STARTED';end if;
 if a.wamid is not null and a.wamid<>p_wamid then raise exception 'CORRELATION_CONFLICT';end if;
 insert into public.wa_lab_status_events(organization_id,channel_id,attempt_id,wamid,status,event_at,evidence_digest) values(a.organization_id,a.channel_id,a.id,p_wamid,p_status,p_at,encode(sha256(convert_to(p_status||p_at::text||p_wamid,'UTF8')),'hex')) on conflict do nothing;
 perform public.lf_wa_project(a.id);
end $$;
create function lf_wa_lab_reconcile_dispatch_evidence(p_attempt uuid,p_evidence jsonb,p_reviewer text) returns void language plpgsql security definer set search_path=pg_catalog as $$
declare a public.wa_lab_outbound_attempts;
begin
 select * into a from public.wa_lab_outbound_attempts where id=p_attempt;
 perform public.lf_wa_lab_inject_status(p_attempt,p_evidence->>'status',(p_evidence->>'timestamp')::timestamptz,p_evidence->>'wamid');
 perform public.lf_wa_audit(a.organization_id,'wa.evidence_reconciled',a.id,'harness:'||p_reviewer);
end $$;
create function lf_wa_immutable() returns trigger language plpgsql set search_path=pg_catalog as $$
begin
 if tg_table_name in('wa_lab_known_updates','wa_lab_status_events') then raise exception 'IMMUTABLE_EVIDENCE';end if;
 if tg_table_name='wa_lab_messages' then
  if (to_jsonb(new)-array['wamid','publication_seq']) is distinct from (to_jsonb(old)-array['wamid','publication_seq']) or (old.publication_seq is not null and new.publication_seq is distinct from old.publication_seq) or (old.wamid is not null and new.wamid is distinct from old.wamid) then raise exception 'IMMUTABLE_MESSAGE';end if;
 elsif tg_table_name='wa_lab_outbound_attempts' then
  if new.text_body<>old.text_body or new.actor_id<>old.actor_id or new.organization_id<>old.organization_id or new.conversation_id<>old.conversation_id or new.channel_id<>old.channel_id or new.channel_epoch<>old.channel_epoch or new.bsuid<>old.bsuid or new.request_hash<>old.request_hash or new.created_at<>old.created_at or (old.started_at is not null and new.started_at is distinct from old.started_at) or (old.completion_token_hash is not null and new.completion_token_hash is distinct from old.completion_token_hash) then raise exception 'IMMUTABLE_ATTEMPT';end if;
 end if;
 return new;
end $$;
create trigger wa_lab_messages_immutable before update on wa_lab_messages for each row execute function lf_wa_immutable();
create trigger wa_lab_attempts_immutable before update on wa_lab_outbound_attempts for each row execute function lf_wa_immutable();
create trigger wa_lab_known_immutable before update on wa_lab_known_updates for each row execute function lf_wa_immutable();
create trigger wa_lab_status_immutable before update on wa_lab_status_events for each row execute function lf_wa_immutable();
insert into wa_lab_unknown_overflow(id,dropped) values(true,0);
do $$declare t record;begin
 for t in select tablename from pg_tables where schemaname='public' and starts_with(tablename,'wa_lab_') loop execute format('alter table public.%I enable row level security',t.tablename);execute format('revoke all on public.%I from public',t.tablename);end loop;
 for t in select p.oid::regprocedure sig from pg_proc p where p.pronamespace='public'::regnamespace and starts_with(p.proname,'lf_wa_') loop execute format('revoke all on function %s from public',t.sig);end loop;
end $$;

commit;
