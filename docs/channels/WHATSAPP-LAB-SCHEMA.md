# LeadFlow — esquema, permisos y pruebas del laboratorio offline de WhatsApp (LF-037)

**Actualización 2026-12-14:** el propietario autorizó implementar esta propuesta revisada únicamente en laboratorio descartable. La evidencia de implementación v2, incidencias y límites se registran en [LF-037.md](../specs/LF-037.md), sin convertir el laboratorio en una conexión operativa a Meta. Las secciones de propuesta siguientes conservan su historial; los casos futuros ahora tienen pruebas de código sujetas a revisión independiente en PR #34.

Versión 1.2 propuesta, 2026-12-13 (America/Lima). Autor inicial Claude; correcciones por Codex, el asistente de OpenAI de este chat denominado «ChatGPT» en los registros anteriores. No son dos autores independientes. La reserva conserva a Claude y el delta requiere revisión ajena a su autor. Concreta el incremento C del [contrato v1.3 de LF-036](WHATSAPP-PILOT-CONTRACT.md) («el contrato»); donde este documento y el contrato discrepen, manda el contrato y la discrepancia es un defecto de esta propuesta.

## 0. Estado y autoridad

- Base: `aadc1899dd3fe0adbaf7458b481a05caae6b1c97` (merge del PR #33). Spec: [LF-037](../specs/LF-037.md).
- Es una propuesta. No hay migración, código, secreto, laboratorio, conexión con Meta ni mensaje. Los bloques SQL son texto para revisar, no un archivo ejecutable; los nombres son candidatos.
- No aprueba ninguna decisión. Antes de programar hacen falta (contrato §1–2): enmiendas aprobadas de PRODUCT, PRD (R11, R10, R09, recorrido 5) y DECISIONS (D-009 nueva, D-002, D-004, D-005, D-006, D-008); revisión independiente de esta propuesta; actualización de la reserva LF-037 con las rutas de §10; autorización expresa de migraciones en laboratorio desechable. Sin dependencias nuevas.
- Prefijo `wa_lab_` en tablas y `lf_wa_` en funciones: el esquema es solo del laboratorio C y no debe confundirse con un canal productivo. Un futuro piloto real necesitará su propio contrato y migración.

## 1. Decisiones de diseño que esta propuesta fija para revisión

| Tema | Propuesta | Motivo |
|---|---|---|
| Roles de base | Runtime existente (sesiones), `lf037_receiver` (webhook), `lf037_dispatcher` (registro restringido del resultado de un intento ya iniciado) y `lf037_harness` (arnés). Ninguno es dueño de tablas ni tiene privilegios directos de tabla. | Iniciar requiere membresía; registrar un resultado externo ya producido no debe perderse por una revocación posterior. El dispatcher no inicia, reenvía, lee conversaciones ni devuelve contenido; receptor y arnés siguen separados. Cuarto rol es propuesta de permiso para revisión, no credencial creada. |
| Acceso a datos | Todo pasa por funciones `SECURITY DEFINER` con `search_path=pg_catalog`, nombres calificados `public.` y `EXECUTE` concedido rol por rol. RLS activado y sin políticas para el runtime: el acceso directo falla. | Mismo patrón que 0009 (LF-034), revisado y probado. |
| Contexto | Lecturas, admisión e inicio exigen `app.user_id`/`app.organization_id` (los fija `withOrganization`) y membresía vigente mediante `public.lf_lock_membership`; actor/rol no llegan como argumentos. Finalización interna usa solo el dispatcher, sin convertirla en una nueva acción de usuario. | Revocación bloquea todo nuevo inicio y toda respuesta con datos comerciales, sin impedir el registro interno del resultado de un inicio anterior. |
| Organización del webhook | El receptor resuelve la organización solo desde `wa_lab_accounts`/`wa_lab_channels`; ignora cualquier organización del cuerpo. | Contrato §4. |
| Reloj | `clock_timestamp()` de PostgreSQL para ventana, caducidad de cursor, cuota y eventos futuros. | Contrato §6–8; un solo reloj. |
| Publicación | Contador por organización actualizado como última fase de cada escritura; lectura en una sola sentencia MVCC sin bloqueos. | Contrato §8 (N2 de la revisión de v1.1). |
| Migración | `src/shared/database/migrations/0010_whatsapp_lab.sql` aplicada solo por `scripts/whatsapp-lab/migrate.mjs` con guardas de destino (§9). | Número y ruta son propuesta; ningún otro runner la aplica. |

## 2. Esquema propuesto

Convenciones: `timestamptz(3)`; UUID con `gen_random_uuid()`; `user_id text` como en `memberships`; claves únicas compuestas donde se referencian; `revoke all ... from public` y RLS activado en todas. Validar NUL y sustitutos sueltos en el texto JSON antes del driver; PostgreSQL ya prohíbe NUL en text y no se construye con chr(0) una comprobación SQL imposible. Los errores defensivos 22021/22P05 se mapean sin eco a INVALID_INPUT; no sustituir caracteres silenciosamente. Ver [funciones de cadenas PostgreSQL](https://www.postgresql.org/docs/16/functions-string.html).

```sql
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
```

Todas las tablas: `alter table … enable row level security; revoke all on … from public;`. No se crean políticas: ningún rol de inicio de sesión lee tablas directamente.

Integridad adicional que la migración debe incluir y probar:

- Un mensaje saliente con `attempt_id` pertenece a la misma conversación y canal que su intento (función de inserción, no FK simple).
- `in_flight_attempt_id` apunta a un intento del mismo canal en `attempting`; se limpia solo por las transiciones de §6.
- Ningún `UPDATE` de `event_at`, `recorded_at`, `created_at` ni de la evidencia; disparadores de inmutabilidad como en 0008.
- BSUID regular: prefijo de país y hasta 128 alfanuméricos; parent BSUID conserva ENT y puede ocupar 135 caracteres completos. No truncar ni usarlo como autorización/unión. Ver [Meta BSUID](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids/). Los alias viejo/nuevo usan la misma validación.
- Cada Message saliente se crea con su intento en la admisión y mantiene id/recorded_at/publication_seq; finalizar, perder respuesta, recibir webhook o repetir clave no crea otro mensaje. Su estado se proyecta desde Attempt, nunca desde la mera existencia de la fila.
- El cuerpo completo firmado no se persiste ni se pasa a logs/errores. Conservar digest y recibo no permite volver a verificar posteriormente la firma sin los bytes originales; no afirmar lo contrario. Evidencia conocida normalizada incluye los campos necesarios para proyección/reproceso, sin guardar extensiones arbitrarias ni datos desconocidos del mismo sobre.

## 3. Roles y privilegios

| Rol | Origen | Privilegios |
|---|---|---|
| Provisionador (`IDENTITY_MIGRATION_URL`) | Existente | Dueño de tablas y funciones; solo lo usa el runner. |
| Runtime (`IDENTITY_RUNTIME_ROLE`) | Existente | `EXECUTE` solo en funciones de sesión: `lf_wa_conversations`, `lf_wa_messages`, `lf_wa_admit`, `lf_wa_start`, `lf_wa_attempt`. No puede finalizar ni marcar resultados externos mediante funciones internas. |
| `lf037_receiver` | Nuevo, `login noinherit nosuperuser nocreatedb nocreaterole nobypassrls` | `EXECUTE` solo en `lf_wa_receive`. No puede llamar funciones de sesión ni de arnés. Cadena de conexión propia `WHATSAPP_LAB_RECEIVER_DATABASE_URL`, que solo lee la ruta del webhook. |
| `lf037_dispatcher` | Nuevo, mismos atributos | `EXECUTE` solo en `lf_wa_finish_dispatch` y `lf_wa_mark_unknown` (§5.2). Conexión `WHATSAPP_LAB_DISPATCH_DATABASE_URL` solo del puerto interno de resultados del servidor; sin función pública HTTP ni acceso de usuario a sus argumentos. No admite/inicia/envía ni lee contenido. |
| `lf037_harness` | Nuevo, mismos atributos | `EXECUTE` solo en `lf_wa_lab_*` (§5.5). Lo usan el arnés y las pruebas, nunca la aplicación. |

Los roles nuevos se crearían por el arnés solo en su clúster desechable/controlado, sin reutilizar ni eliminar roles preexistentes. Roles son objetos de clúster, no de una base: el runner debe comprobar propiedad de esa ejecución antes de cualquier limpieza; la propuesta no concede CREATE ROLE al runtime. En la transacción de migración, revocar EXECUTE de PUBLIC y de los cuatro roles en TODAS las funciones nuevas antes de conceder la allowlist exacta; funciones internas de proyección solo al propietario. Revocar también privilegios de tabla heredados de defaults y pertenencias de rol, no solo los de PUBLIC.

Pruebas obligatorias: ninguno de los cuatro roles tiene SELECT/INSERT/UPDATE/DELETE/TRUNCATE sobre ninguna tabla wa_lab_*; cada rol recibe 42501 al llamar funciones de otro rol; acceso directo falla aunque fije app.organization_id. Dispatcher no puede iniciar, recibir webhooks, revisar unknown, cambiar actores/organizaciones o leer conversaciones. Las tres conexiones de aplicación deben apuntar a la misma base marcada de esa ejecución con su rol esperado; nunca caer a IDENTITY_MIGRATION_URL.

## 4. Orden de bloqueos y publicación

Orden global único para toda transacción escritora: receptor, sesión, dispatcher y arnés.

0. Capacidad global de cuarentena, solo si receptor/arnés va a modificarla; antes de todos los bloqueos de organización. Ningún otro camino lo toma ni vuelve a él después.
1. Membresía (`lf_lock_membership`), solo en funciones de sesión.
2. Bloqueos de negocio por organización: `pg_advisory_xact_lock(hashtextextended('lf037-org:'||org,0))` en orden de UUID ascendente.
3. Filas de canal `FOR UPDATE` en orden de `id` ascendente.
4. Conversaciones `FOR UPDATE` en orden de `id` ascendente.
5. Intentos `FOR UPDATE` en orden de `id` ascendente.
6. Buckets de cuota `FOR UPDATE` en orden `(channel_id,day)`.
7. Fase final: `UPDATE wa_lab_publication_counters SET value=value+n WHERE organization_id=$1 RETURNING value` por organización en orden de UUID ascendente; luego asignar ese intervalo a las filas nuevas (`publication_seq`) y terminar. Sin más trabajo comercial ni I/O después.

Prohibido volver a un nivel anterior tras tomar uno posterior. Los bloqueos advisory de LF-034 (`lf034-*`) no se toman nunca junto con estos.

Revalidación (contrato §5, R4): tras el paso 3, releer asociación cuenta/canal/organización, `state` y `epoch`. Si cambió la pertenencia o el conjunto a bloquear, `rollback` sin efectos y el receptor responde 503. Un canal revocado admite evidencia histórica de intentos de su asociación original sin reactivarse ni admitir envíos.

El dispatcher primero lee el intento SIN bloquear solo para descubrir organización/canal/conversación; después toma los bloqueos desde el paso 2 y, tras el paso 5, relee y valida asociación, estado, started_at y capacidad de finalización. Si cambió el conjunto, rollback sin tomar bloqueos fuera de orden. El token se vincula al channel_epoch ORIGINAL almacenado del intento; no se exige que coincida con el epoch actual del canal, pues impediría registrar resultados después de una revocación. Cambios actuales nunca reactivan canal ni autorizan otro envío. El abandono de prepared del arnés sigue también 2–5 y revalida después del bloqueo del intento.

Lectura (primera página), en una única sentencia y sin `FOR UPDATE/FOR SHARE` ni bloqueos advisory:

```sql
with c as (select value from public.wa_lab_publication_counters where organization_id=$org)
select (select value from c) as upper_sequence, m.*
from public.wa_lab_messages m
where m.organization_id=$org and m.conversation_id=$conv
  and m.publication_seq is not null and m.publication_seq<=(select value from c)
order by m.recorded_at desc, m.id desc
limit $limit+1;
```

Páginas siguientes: mismo filtro con `upper_sequence` del cursor y keyset estricto `(recorded_at,id) < ($t,$id)`. Correcto porque el contador se actualiza con bloqueo de fila y confirma en la misma transacción que sus filas: un snapshot que ve el valor *c* ve todas las filas con secuencia ≤ *c*. Las conversaciones usan el mismo patrón con `(created_at,id)`.

## 5. Funciones

Todas `security definer set search_path=pg_catalog`, nombres calificados, errores con `errcode` tipado y sin eco de contenido. Firmas candidatas:

### 5.1 Sesión (runtime)

| Función | Contrato |
|---|---|
| `lf_wa_conversations(p_org uuid,p_limit int,p_after_at timestamptz,p_after_id uuid,p_upper bigint) returns setof record` | Lista paginada (§4). `p_upper` null en la primera página. Devuelve `upper_sequence`, conversación, contacto, `windowExpiresAt`, `channelState`, `outcomeReviewRequired`. |
| `lf_wa_messages(p_org uuid,p_conversation uuid,p_limit int,p_after_at timestamptz,p_after_id uuid,p_upper bigint)` | Mensajes con su intento y la cuota del día actual del canal. Conversación ajena o inexistente → sin filas (la ruta responde 404). |
| `lf_wa_admit(p_org uuid,p_conversation uuid,p_key uuid,p_hash text,p_text text) returns jsonb` | Admisión idempotente. Orden: consultar `(org,actor,key)`; si existe y `request_hash` coincide → `replay` con el intento y su mismo Message; si difiere → `conflict`. Dos admisiones simultáneas con la misma clave: la que pierde la restricción única relee la fila ganadora y responde `replay` o `conflict`, sin crear otra fila. Si no existe: bloqueos §4 y revalidaciones del contrato (canal/epoch/identidad, revisión, ventana, vuelo, separación y cuota); crear intento prepared con destino inmutable y su ÚNICO Message outbound/simulated, wamid null, event_at/recorded_at de la admisión. Publicar ese Message en fase final del mismo commit. Se muestra «Preparado», nunca «Enviado» por existir la fila. Cada rechazo de admisión previo a crear intento no crea nada y devuelve su código. |
| `lf_wa_start(p_attempt uuid) returns jsonb` | Inicio único: revalida autorización/condiciones tras bloquear; prepared→attempting, consume unidad y fija vuelo/started_at/usage_day. Genera capacidad aleatoria de 32 bytes solo en este inicio, guarda únicamente SHA-256 ligado al intento y su channel_epoch original y devuelve el token EN CLARO una sola vez al puerto interno del servidor junto a started_now. Nunca en HTTP, lecturas, errores, logs o fixtures persistentes. Ya iniciado devuelve already_started SIN token; no reemitirlo si se pierde la respuesta del commit. Canal revocado antes del inicio puede cerrar el prepared como rejected/none con RECONNECT_REQUIRED, sin consumo ni token; si falta membresía se deniega y el prepared solo podrá abandonarse por arnés. |
| `lf_wa_attempt(p_org uuid,p_attempt uuid) returns jsonb` | Lectura autorizada coherente del Attempt, su Message y cuota actual para construir respuesta/repetición; revalida sesión, membresía y acceso a conversación. No reutilizar el snapshot prepared previo al transporte ni convertir la respuesta interna del dispatcher en datos comerciales. |

### 5.2 Registro interno del resultado (`lf037_dispatcher`)

Estas funciones requieren el rol dispatcher Y la capacidad del inicio; un attempt_id no basta. Tras bloquear §4, comprobar formato del token, hash contra el guardado en ESE intento, epoch original y consumo pendiente. Token ajeno/incorrecto o intento inexistente → error genérico COMPLETION_NOT_AUTHORIZED sin estado ni efectos. Capacidad ya consumida → COMPLETION_ALREADY_RECORDED sin nueva mutación ni reenvío. Consumir token y registrar el resultado en la misma transacción: rollback no lo consume; pérdida de confirmación no autoriza reutilizarlo con otro resultado. El rol no puede leer hashes, emitir, recuperar o rotar capacidades ni consultar otros intentos. Suponer una coincidencia de ID por disciplina del servidor ya no es parte de la autorización.

No exigir membresía actual del actor: eso impediría registrar un resultado previo a la revocación. Derivar ámbito del intento y validar vínculo del token; no aceptar ámbito/actor por argumento ni cambiar destino/texto/epoch/cuota. Capacidad queda solo en memoria del servidor hasta una finalización; no viaja en biz_opaque_callback_data, que sigue siendo solo attempt_id. No hay endpoint público de finalización. Retorno interno acotado {attemptId,dispatchState,deliveryState}, sin contenido. Credencial de dispatcher y token nunca llegan al navegador. Esto propone campos y comportamiento futuros, no genera un secreto en esta tarea.

| Función | Contrato |
|---|---|
| `lf_wa_finish_dispatch(p_attempt uuid,p_completion_token text,p_outcome text,p_wamid text,p_error text) returns jsonb` | Valida/consume capacidad junto a aceptación verificada o rechazo definitivo. Sin segundo registro con token consumido. Mantiene Message/fechas/publicación; vínculo wamid coherente, historia y proyección no regresiva. Libera vuelo solo si apunta a ese intento. Un webhook que ya resolvió el intento no se degrada; aun así el token se consume al registrar esta recepción interna. Al salir de unknown limpia su plazo. Evidencia contradictoria se registra como conflicto sin borrar entrega. |
| `lf_wa_mark_unknown(p_attempt uuid,p_completion_token text) returns jsonb` | Valida/consume la misma capacidad que finish: solo UNA de ambas funciones puede ganar. Sin evidencia resolutiva, unknown y bloqueo de conversación con liberación de su vuelo, sin devolver consumo. Si ya hay evidencia resolutiva, conservarla y registrar el consumo sin degradar. Message existente y visible. Commit no confirmado →503, no presumir consumo ni liberación; consultar por ruta autorizada o reconciliar desde arnés. |

Si mark_unknown ya consumió la capacidad y llega después un acuse HTTP distinto, el dispatcher no puede usarla otra vez. Esa evidencia tardía se resuelve mediante webhook verificado o la función auditada de reconciliación de evidencia del arnés (§5.5); no emitir token sustituto ni convertirla en un reenvío. Si se pierde el token por caída del proceso o respuesta perdida de start, el arnés es la salida, no una lectura de credenciales. Una carrera entre dos llamadas con el mismo token tiene como máximo una mutación; comparar sus efectos atómicos y no tratar el error del perdedor como un nuevo resultado de transporte.

Antes de responder a la persona tras el transporte, revalidar sesión/membresía/acceso a la conversación usando el runtime; si fue revocada, responder 401/404 sin contenido, AUNQUE el dispatcher haya conservado correctamente el resultado. Revocación entre admisión e inicio deniega inicio; revocación entre inicio y resultado no deshace lo iniciado ni impide su registro interno. La desconexión del canal tampoco impide conservar evidencia histórica. El arnés no sustituye esta finalización normal.

### 5.3 Receptor (`lf037_receiver`)

`lf_wa_receive(p_digest text,p_updates jsonb) returns jsonb`. La ruta valida firma sobre bytes originales, tamaño, UTF-8, JSON, profundidad ≤32 y ≤1000 actualizaciones. No pasa el cuerpo bytea a persistencia: normaliza candidatos por allowlist, sin copiar campos arbitrarios. La función vuelve a validar forma/límites de candidatos y deriva sus asociaciones; confiar en el rol receptor no permite que p_updates elija organización. Ni el cuerpo original ni parámetros de contenido se registran en logs/errores de aplicación o PostgreSQL.

1. Si p_digest ya consta como recibo confirmado o en cuarentena de desconocidos → duplicate sin efectos (200).
2. Resolver TODAS las actualizaciones antes de persistir contenido: cuenta por entry.id, canal cuando haya metadata y correlación por cuenta+wamid/intento si falta metadata, como §4 del contrato. Cuenta conocida sin correlación suficiente → huérfano de esa cuenta, no desconocido. Nunca persistir texto/PII de cuenta no registrada o número desconocido sin vínculo compatible. Resolver/tomar bloqueos/revalidar conforme a §4 antes de efectos.
3. Si hay partes desconocidas, registrar solo digest/tipo/fecha en cuarentena acotada o incrementar dropped bajo su bloqueo de capacidad. Si el sobre es íntegramente desconocido, NO insertar inbound_envelopes ni known_updates: a partir del límite solo queda contador agregado. dropped cuenta recepciones no rastreables, no promete deduplicación exacta después de llenar la cuarentena. Si el sobre es mixto, el recibo guarda solo metadatos globales y known_updates guarda exclusivamente las actualizaciones permitidas de cuentas conocidas; ninguna parte desconocida queda embebida en payloads conocidos. No existe columna body ni tabla alternativa de bytes crudos.
4. Payload persistible conocido es una proyección explícita: mensaje (id, tipo, timestamp, BSUID/alias y texto/perfil acotados si procede); estado (wamid, timestamp, status, callback UUID si existe, destinatario y códigos de error necesarios); identidad (tipo, alias anterior/nuevo); account_update (tipo y asociación/razón tipadas necesarias); unsupported (solo tipo/id/fecha). Sin cabeceras, firma, tokens, URLs de descarga, errores crudos, campos de otro entry ni extensiones no listadas. Huérfanos conservan en known_updates la evidencia necesaria para correlacionar después; eventos futuros apuntan a known_update_id para reprocesar sin cuerpo completo. La variante digest se calcula sobre evidencia canónica, no sobre datos descartados.
5. Aplicar solo después de bloquear/revalidar: alias/conflictos sin fusión, mensajes/ventana con reloj de evento, estados y huérfanos por cuenta, PARTNER_REMOVED idempotente, diferidos y tipos no admitidos. Las inserciones de evidencia, cuarentena/contador y efectos conocidos pertenecen a la misma transacción; si cualquier parte necesaria falla, rollback total y 503, no acuse parcial.
6. Publicar (§4 paso 7) y devolver accepted. Unknown-only confirmado también responde 200 aunque no cree recibo global. No conservar bytes para repetir la firma: recepción valida firma en memoria; reproceso interno usa únicamente evidencia conocida normalizada y auditada.

### 5.4 Proyección de estados (función interna, no concedida)

`lf_wa_project(p_attempt uuid)`: recalcula delivery_state y delivery_conflict desde toda la evidencia con las reglas del contrato §6 (read > delivered > sent; failed posterior a entrega marca conflicto sin borrar entrega; sent frente a failed usa timestamp mayor, empate favorece failed y conflicto). Evidencia resolutiva válida de un intento con started_at permite attempting/unknown→accepted sin reenviar; fija wamid coherente en intento/Message, limpia observation_expires_at al salir de unknown y libera vuelo SOLO si apunta a ese intento, todo atómico. No usar un callback para inventar inicio de un prepared sin started_at: conflicto/cuarentena. Recalcular outcome_review_required; preservar evidencia positiva ante HTTP tardío. El Message ya existe y su identidad/publicación no cambian. Nunca limpiar el vuelo de otro intento ni devolver consumo por observar un estado.

### 5.5 Arnés (`lf037_harness`)

| Función | Uso |
|---|---|
| `lf_wa_lab_register_account(...)`, `lf_wa_lab_register_channel(...)` | Crear asociaciones sintéticas. Nunca desde la aplicación. |
| `lf_wa_lab_abandon_prepared(p_attempt uuid,p_reviewer text)` | Bajo 2–5, exigir prepared, started_at null, sin token ni vuelo propio. Cambiar a rejected/none con error ABANDONED y auditar IDs/revisor/fecha; conservar Message e historia, sin consumo, transporte o reenvío. Si start ganó, denegar sin llamar «No enviado» a un intento ya iniciado; si abandono ganó, start no puede autorizar. Repetir el mismo abandono es no-op auditado, nunca otro envío. |
| `lf_wa_lab_review_unknown(p_attempt uuid,p_reviewer text)` | Marca revisado un `unknown` concreto tras confirmación humana; no lo resuelve, no devuelve cuota ni reenvía. Audita IDs, actor y fecha. |
| `lf_wa_lab_reconcile_in_flight(p_channel uuid,p_reviewer text)` | Para R3: con el intento en `attempting` y sin confirmación, lo pasa a `unknown` y libera el canal. Nunca por tiempo transcurrido. |
| `lf_wa_lab_reprocess_deferred(p_event uuid,p_reviewer text)` | Reprocesa un evento diferido solo si ya es temporalmente admisible; auditado. |
| `lf_wa_lab_inject_status(...)` | Solo para pruebas de transporte simulado; inserta evidencia como si llegara del receptor, por el mismo camino de proyección. |
| `lf_wa_lab_reconcile_dispatch_evidence(p_attempt uuid,p_evidence jsonb,p_reviewer text)` | Registrar evidencia sintética explícita y tipada de un inicio anterior cuando su capacidad se perdió/consumió; valida ámbito e identidad del intento, registra origen/revisor y aplica mismas reglas no regresivas, sin emitir capacidades ni admitir/iniciar/reintentar. No basta un plazo o un resultado inventado. Esta función de arnés no se concede a dispatcher ni runtime. |

Prepared no es una cola ni promesa de envío futuro. UI muestra «Preparado, sin iniciar; requiere revisión del laboratorio»; repetir la clave devuelve esa preparación sin intentar el primer inicio. Se elige cierre explícito por arnés, no reanudación automática. Tras abandono confirmado, la combinación rejected/none (que el CHECK limita a started_at null) permite mostrar «No enviado: preparación cancelada», sin añadir campos HTTP ni confundirla con failed del proveedor. Rejected/failed corresponde a rechazo después de iniciar. Crear otra acción humana usa nueva clave y todas las revalidaciones; ningún abandono reenvía la acción antigua.

## 6. Activación del laboratorio

Variables de servidor leídas en tiempo de ejecución (nunca `NEXT_PUBLIC_*` ni fijadas en `next.config`):

| Variable | Valores |
|---|---|
| `WHATSAPP_LAB_ENABLED` | Ausente o `false` → deshabilitado. `true` → exige el resto. Otro valor → configuración inválida. |
| `LEADFLOW_RUNTIME_MODE` | Exactamente `local-lab` cuando está habilitado. |
| `APP_ORIGIN` | `http://127.0.0.1:<puerto>` o `http://[::1]:<puerto>`, sin usuario, contraseña, ruta distinta de `/`, consulta ni fragmento. |
| `WHATSAPP_LAB_RECEIVER_DATABASE_URL` | Rol `lf037_receiver` sobre la base del laboratorio, en loopback. |
| `WHATSAPP_LAB_DISPATCH_DATABASE_URL` | Rol `lf037_dispatcher` sobre la misma base marcada, solo del registro interno de resultados; nunca runtime SQL de sesión ni cliente. |
| `WHATSAPP_LAB_WEBHOOK_SECRET`, `WHATSAPP_LAB_CURSOR_SECRET` | 32 bytes aleatorios generados por el lanzador en cada ejecución, distintos entre sí; no se escriben en disco ni en logs. |

`NODE_ENV` no interviene: el mismo `next build` + `next start` sirve para pruebas con el laboratorio deshabilitado y habilitado (contrato §3, R2).

Tres capas, todas obligatorias:

1. **Al arrancar** — `src/instrumentation.ts` exporta `register()`; en el runtime de Node llama a `assertLabConfig(process.env)` de `src/modules/whatsapp-lab/config.ts`. Deshabilitado → no hace nada y no carga claves. Habilitado con configuración válida → no hace nada más. Inválido o inseguro → lanza un error con un código fijo, sin imprimir valores. Inspección de Next 16.4.6: el archivo se detecta en la raíz o en `/src`, y `register()` se ejecuta en `prepare()` relanzando su error. No está demostrado si eso termina el proceso de `next start` o solo hace fallar la primera petición; C19 debe demostrarlo y, si no termina, la capa 3 lo cubre.
2. **En cada ruta** — las cuatro rutas llaman primero a `labGate()`, que repite la validación (pura, sin I/O) y responde 404 sin cuerpo informativo si está deshabilitado o es inválido, antes de leer el cuerpo, la sesión o la base. Las claves y el adaptador simulado se cargan solo después. Ninguna cabecera (`Host`, `Origin`, `X-Forwarded-*`) habilita nada.
3. **Lanzador** — scripts/whatsapp-lab/launch.mjs valida antes de arrancar y genera claves efímeras solo en el futuro laboratorio autorizado. Ejecuta directamente Node + la CLI next start --hostname <ip> --port <puerto>, sin shell/npm intermedio, y conserva identidad PID+tiempo de inicio del hijo. /proc/<pid>/net/tcp{,6} describe el espacio de nombres de red, NO propiedad exclusiva del PID: no usar todas sus filas como sockets del servidor. Enumerar descriptores /proc/<pid>/fd, resolver socket:[inode] y cruzar esos inodes con tcp/tcp6 en estado LISTEN. Si Next crea descendientes, comprobar parentesco e identidad estable y hacer el mismo cruce solo para ese árbol. Comparar direcciones/puertos de los sockets realmente poseídos: debe existir el configurado y no un listener del árbol en wildcard/interfaz externa. Un listener ajeno no prueba readiness ni hace fallar por su dirección.

   Solo después de atribuir socket/IP/puerto al proceso correcto comprobar respuesta HTTP. Salida prematura, puerto ocupado por otro proceso, falta de permisos para atribuir sockets, identidad cambiada o plazo máximo de 30 segundos → fallo cerrado; no reutilizar un servidor ajeno. Limpieza solo del árbol lanzado cuya identidad siga coincidiendo, nunca del dueño ajeno del puerto. C19 debe incluir listener ajeno en el mismo namespace y servidor propio ligado a wildcard. Solo Linux, como CI; no se demuestra desde Windows ni por inspección documental. Fuente: [proc_pid_net(5)](https://man7.org/linux/man-pages/man5/proc_pid_net.5.html).

## 7. Contratos HTTP

Son los cuatro del contrato §8, sin cambios. Archivos candidatos:

- `src/app/api/channels/whatsapp/webhook/route.ts` (sin sesión; `lf037_receiver`).
- `src/app/api/organizations/[organizationId]/conversations/route.ts` (GET).
- `src/app/api/organizations/[organizationId]/conversations/[conversationId]/messages/route.ts` (GET y POST).

Secuencia del POST: runtime autentica/admite y crea intento+Message (§5.1) → si nuevo, runtime autoriza inicio → transporte local en proceso → puerto de resultados con dispatcher (§5.2), aunque la membresía se haya revocado mientras esperaba. Después revalidar acceso de sesión y solo entonces construir la respuesta comercial. No exponer operaciones del dispatcher como rutas ni aceptar sus IDs/outcomes del cuerpo HTTP.

Solo el resultado de inicio NUEVO cuyo commit está confirmado autoriza esa única llamada al transporte. already_started, replay o pérdida de confirmación del inicio no autorizan invocar ni reintentar; conservar evidencia y aplicar recuperación sin presuponer rollback. Este control es del servidor, no del estado del botón.

Admisión/Message/publicación son un solo commit; fallo de cualquiera revierte ambos. Si se pierde respuesta del transporte y mark_unknown confirma, 202 contiene el MISMO Message publicado y Attempt unknown; recargar o repetir no lo pierde ni duplica. Repetición: admit devuelve replay sin transporte; unknown/attempting aún sin resultado confirmado →202 con advertencia, accepted/rejected conocidos →200 con su estado, prepared →200 indicando únicamente preparación, sin autorizar un segundo inicio por la repetición. No fabricar success de envío por esos códigos. Si el usuario perdió acceso, 401/404 sin contenido aunque el registro interno haya terminado. Demás respuestas/códigos según contrato §8.

## 8. Plan de pruebas

Capas: **U** unitarias (Vitest, sin red ni base); **I** integración con PostgreSQL desechable, roles separados y la migración real; **E** navegador real contra `next build` + `next start` lanzado por el lanzador.

| Caso | Capa | Evidencia exigida |
|---|---|---|
| C01 roles/org/cursor falsificado | I, E | Owner, admin y sales leen y responden en su organización; otra organización recibe 404; cursor de otra org/actor → 422. |
| C02 firma, UTF-8, JSON, tamaño, profundidad, 1001 actualizaciones | U, I | 401/400/413/415 sin filas nuevas ni logs con contenido; 3 000 000 bytes sin Content-Length; texto válido insertable sin evaluación SQL de chr(0). |
| C03 sobre multi-org con fallo al final | I | Rollback completo y 503; repetir el sobre lo aplica una vez. |
| C04 duplicados concurrentes y variantes | I | Diez entregas concurrentes → un mensaje y una proyección; variantes conservadas. |
| C05 desconocidos, sobre mixto y cuarentena llena | I | Usar textos/nombres centinela distintos conocidos/desconocidos: 200, ningún centinela desconocido en NINGUNA tabla/log/recibo. Unknown-only sin recibo global; fila 1001 solo dropped. Sobre mixto conserva exclusivamente evidencia conocida. Reintento y fallo de persistencia mantienen atomicidad. |
| C06 precedencia de estados, `failed` sin metadata/callback | U (proyección), I | Todos los órdenes; resolución por cuenta + `wamid` sin inventar campos. |
| C07 HTTP perdido, webhook antes del acuse y recarga/replay | I, E | Desde admisión existe un solo Message/Attempt; 202 y GET tras recarga conservan su ID/publicación/texto e incertidumbre; replay sin segundo envío. Webhook/acuse tardíos actualizan evidencia sin duplicar ni degradar, incluso si preceden a mark_unknown. |
| C08 siete días, evidencia tardía o contradictoria | I | `observation_expired` sin fracaso ni devolución; contradicción → conflicto. |
| C09/C10 BSUID, cambios de identidad, parent_user_id, otro portafolio | I, U | Sufijos regulares de 64/65/128 válidos y 129 inválido; parent ENT de hasta 135 caracteres completos válido, exceso/formato inválido rechazados. Sin truncado ni fusión; payload recipient sin to. |
| C11 revocación entre resolución y bloqueos, y entre inicio y resultado | I | Revalidar receptor y conservar historia. Revocación antes de start impide inicio; tras start, dispatcher registra aceptación/rechazo/unknown sin nuevo envío ni devolver contenido al actor revocado. Canal liberado solo por su intento, sin limpiar vuelo posterior. |
| C12 ventana, eventos atrasados/futuros, 131047 | I | Ventana por `event_at`; vence tras esperar bloqueos → sin inicio. |
| C13 4096/4097 puntos, 4096 emojis escapados, NUL, sustitutos | U, I | Límite de texto y bytes separado; insertar texto válido y emoji con restricciones reales. NUL/sustitutos rechazados antes del driver con INVALID_INPUT sin eco; integridad de transacción ante errores defensivos. |
| C14 claves simultáneas/reutilizadas, cambio de alias/epoch/membresía | I | Un intento; 409 si cambia (versión, conversación, texto); repetición 200 sin transporte. |
| C14/P1 prepared abandonado | I, E | Caída tras admisión y revocación antes de start dejan prepared visible sin promesa de envío; arnés lo cierra ABANDONED, sin consumo/llamada y con mismo Message. Carrera abandono/start: solo uno gana; no mostrar No enviado si ganó inicio. |
| C11/P2 capacidad del dispatcher | I | Token de A con ID de B, otra org/epoch original, token incorrecto, ausente o consumido: sin efectos ni datos. Dos finales concurrentes: un solo consumo/resultado. Revocar epoch ACTUAL no invalida evidencia de token ligado al epoch ORIGINAL del intento. Hash/capacidad ausentes de HTTP/logs/lecturas. |
| C15 cambio de día, cuota concurrente, 131056 | I | 20 unidades exactas bajo concurrencia; bucket original; sin reintento automático. |
| C16 publicación retenida, rollback, sobres en orden opuesto | I | GET responde mientras un escritor retiene la fase final (medir esperas en `pg_stat_activity`); sin omisiones ni duplicados; sin interbloqueos. |
| C17 respuestas antiguas, cambio de org/conversación/día, doble clic | E | Sin sobrescritura ni destinatario equivocado; un solo intento. |
| C18 móvil, teclado, axe, error de confirmación | E | Foco, borrador y clave preservados; «Simulación: no enviado a WhatsApp» visible. |
| C19 activación y propiedad de socket con el mismo build | E, I | Deshabilitado 404 sin claves; configuración segura funciona con NODE_ENV production. Listener AJENO wildcard no provoca falso fallo ni sustituye readiness; proceso PROPIO wildcard sí falla. Puerto ocupado/salida prematura o atribución ilegible fallan cerrado sin matar el servicio ajeno. Host no habilita. |
| C20 tipo no admitido y eco | I, E | `unsupported`, sin descarga ni historial fingido. |
| C21 `unknown` persistido y no confirmado; revisión | I, E | Persistido: canal libre, conversación bloqueada con `OUTCOME_REVIEW_REQUIRED`; no confirmado: canal bloqueado hasta `lf_wa_lab_reconcile_in_flight`; nunca por tiempo. |
| C22 evento futuro y reproceso | I | Sin efecto hasta `lf_wa_lab_reprocess_deferred` cuando ya es admisible; auditado. |

Además: privilegios de los cuatro roles (§3), EXECUTE de PUBLIC revocado, dispatcher sin lectura/inicio y runtime sin finalización; inmutabilidad de evidencia y unicidad Message/Attempt; guardas §9; suites existentes sin flag. Medir memoria/latencia del sobre límite. Ninguna prueba nueva de esta tabla se ejecuta en la tarea documental; serán criterios de implementación autorizada.

## 9. Migración y guardas de destino

- `scripts/whatsapp-lab/migrate.mjs` aplica solo `0010_whatsapp_lab.sql` con el patrón de 0009: exige el registro de `0009_ai_assistant` con su checksum, rechaza un checksum distinto de 0010 y concede `EXECUTE` por rol al final de la misma transacción.
- Guardas antes de conectar: host `127.0.0.1` o `::1`; nombre de base `^lf037_[a-z0-9_]+_lab$`; la base debe contener la marca `wa_lab_target(run_id)` que el arnés crea en la misma ejecución, y el `run_id` debe coincidir con el del lanzador. Si falla cualquiera, no hay conexión de escritura.
- El arnés crea la base y los roles, aplica las migraciones 0001–0010 en orden y, al terminar, borra la base y los roles. No se toca ninguna base existente ni la instalación local.

## 10. Rutas que se reservarían para implementar

No reservadas todavía; se añadirán a LF-037 solo tras la aprobación de la implementación:

`src/shared/database/migrations/0010_whatsapp_lab.sql`, `scripts/whatsapp-lab/**`, `src/instrumentation.ts`, `src/modules/whatsapp-lab/**`, `src/app/api/channels/whatsapp/**`, `src/app/api/organizations/[[]organizationId]/conversations/**`, `src/app/app/[[]organizationId]/conversations/**`, `tests/unit/whatsapp-lab/**`, `tests/integration/whatsapp-lab/**`, `tests/whatsapp-lab-e2e/**`, `vitest.whatsapp-lab.config.ts`, `playwright.whatsapp-lab.config.ts`, `.github/workflows/ci.yml` (pasos de laboratorio sin red ni secretos persistentes), además de docs/HANDOFF.md, docs/ROADMAP.md, docs/specs/LF-037.md y este documento.

## 11. Puntos abiertos para la revisión

1. Revisar/aprobar la separación en cuatro roles de §3, incluido dispatcher restringido para el resultado tras revocación; no simplificarlo dando finalización al usuario ni recepción al runtime.
2. V1.1 propone NO conservar cuerpo crudo: solo recibo/digest y evidencia conocida normalizada, con exclusión de contenido desconocido incluso en lotes mixtos. Revisar allowlist y garantías de reproceso antes del código; esto no aprueba retención productiva.
3. Comportamiento real de `next start` cuando `register()` lanza (C19).
4. Si la cuota de 20 por canal y día y la separación de 6 s, propuestas para D-004, son las que se quieren probar.

Retención C (D-006 todavía propuesta): known_updates.payload puede duplicar el texto conocido de messages.text_body. Ambas copias, huérfanos, diferidos, auditoría, hashes/capacidades y artefactos temporales del arnés pertenecen al laboratorio y se eliminan al cerrarlo; no borrar solo Messages ni conservar dumps de contenido. No introducir logs con payload/token. Verificar limpieza de todas las tablas/archivos de esa ejecución sin tocar bases/roles ajenos. No es aprobación de retención productiva ni afirmación de borrado ya ejecutado.

## 12. Corrección documental v1.1, no implementación

El propietario pidió que ChatGPT corrigiera los seis hallazgos de su revisión de ecd1be7c; no autorizó construir el laboratorio. La reserva original de Claude se conserva y el relevo se registra en spec/HANDOFF. El nuevo delta requiere revisión ajena al autor.

| Hallazgo | Cambio | Evidencia de implementación futura |
|---|---|---|
| F1 SQL/texto | Retirar chr(0) de los CHECK y validar Unicode antes de PostgreSQL | C02/C13: insertar texto válido y rechazar entradas inválidas sin eco |
| F2 contenido desconocido | Sin bytes crudos persistidos; recibos de metadatos, known_updates por cuenta y cuarentena realmente acotada | C03/C05: centinelas desconocidos ausentes de todas las tablas/logs, también en sobres mixtos y al superar capacidad |
| F3 mensaje incierto | Message único creado/publicado con la admisión; resultados solo actualizan evidencia/estado del mismo intento | C07/C14/C21: 202, GET, recarga/replay y evidencia tardía mantienen ID/publicación y cero segundo envío |
| F4 revocación en vuelo | Dispatcher restringido registra resultados sin requerir membresía aún activa; acceso comercial se revalida después | C01/C11: revocar en ambos lados de start; conservar resultado sin nueva autorización ni datos para actor revocado |
| F5 BSUID | Límites regulares/ENT conforme a formato oficial, sin truncar | C09/C10: bordes 64/65/128/129 y parent completo 135 |
| F6 propiedad socket | Atribución mediante descriptores/inodes e identidad del proceso, no listado del namespace | C19: proceso propio/ajeno, puerto ocupado, wildcard y permisos insuficientes |

Son pruebas propuestas. LF-037 sigue sin SQL ejecutado, código, roles, claves, migraciones, cambios de configuración o llamadas de Meta. No declarar satisfechos estos casos mediante la suite de coordinación. La aprobación del cuarto rol y de la política de evidencia normalizada también sigue pendiente; no cambia las decisiones compartidas en esta rama.

## 13. Corrección documental v1.2 tras revisión de 0cd46986

P1 elige abandono explícito de prepared desde arnés con estado de no inicio verificable; P2 añade capacidad aleatoria de un solo uso del inicio, solo hash/epoch original en base y consumo atómico; P3 incluye dispatcher y paso 0, con descubrimiento sin bloqueo y revalidación tras 2–5; P4 hace explícitas las dos copias de texto y su borrado de laboratorio; P5 aclara identidad de autor. Codex y «ChatGPT» son denominaciones del mismo asistente de esta sesión, no dos revisores independientes. Git conserva la identidad configurada de autor/committer del propietario; no se afirma firma criptográfica del modelo. Claude escribió v1.0; Codex escribió los deltas v1.1/v1.2. Nueva revisión de v1.2 pendiente.
