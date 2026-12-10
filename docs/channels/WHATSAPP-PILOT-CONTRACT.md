# LeadFlow — propuesta de WhatsApp y laboratorio offline

Versión 1.1 propuesta. LF-036, ChatGPT; fecha de consulta 2026-12-10 (America/Lima). Sustituye v1.0, no los requisitos aprobados del producto.

## 1. Autoridad y condiciones de entrada

Base ed96774d0408b21b4358d5fae36c9c4be1eeaac1, merge real de PR #32. Reserva y spec anteriores al contrato; cuatro rutas en la [spec LF-036](../specs/LF-036.md). Claude revisó 2663e72b; esta corrección requiere otra revisión. Presupuesto de esta tarea USD 0 / S/ 0. Sin código, migraciones, secretos, servicios, mensajes, pagos, despliegue ni merge autorizados. La instalación local no se modifica. IA y AUTOPILOT no envían; BACKLOG sigue intacto con execution_enabled=false.

Tres puertas distintas:

1. Integrar esta propuesta requiere autorización de merge y solo integra documentación.
2. Implementar C requiere revisión independiente de v1.1, aprobación expresa de contratos/esquema/permisos y de las enmiendas compartidas siguientes, reserva LF-037 y autorización de migraciones en laboratorio descartable. No se presumen dependencias nuevas.
3. Conectar un piloto real requiere otra propuesta y autorización de activos, proveedor, custodia, privacidad, operación, destinatarios, cuotas y presupuesto. C y su merge no abren esta puerta.

## 2. Enmiendas propuestas, todavía no aprobadas

PRODUCT/PRD/DECISIONS siguen vigentes y fuera de esta reserva. El siguiente trabajo documental debe cubrir sus rutas y registrar fecha, propietario y candidato aprobado antes de escribir código.

| Documento/decisión | Concreción propuesta | Puerta |
|---|---|---|
| PRODUCT, exclusión de conectores | Ampliación WhatsApp oficial: recepción y respuesta de texto exclusivamente humana; primero simulación offline. Sin campañas, scraping, masivos ni automatización de IA. | Antes de C |
| PRD nuevo R11 | Canal aislado por organización; identidad con teléfono opcional; recepción firmada/durable; bandeja paginada; envío humano idempotente local; estados e incertidumbre conforme a v1.1. C simula transporte y no conecta Meta. | Antes de C |
| R10 / D-002 | Solo owner configura canal; owner/admin/sales leen y responden con membresía vigente. Datos compartidos dentro tenant, sin ACL por vendedor ni poder implícito sobre Meta. | Antes de C |
| R09 / recorrido 3 | Conservar «No existe ruta de envío automático»: generar/copiar IA nunca envía. Nuevo recorrido 5 con previsualización y confirmación humana; etiqueta «Simulación: no enviado a WhatsApp» en C. | Antes de C |
| D-009 nueva, propuesta no registrada | Canal oficial como ampliación; activos y consumo del titular sin crédito LeadFlow; C usa simulated sin red; modo real separado. | Antes de C |
| D-004 | Proponer 20 intentos/canal/día UTC, un intento en vuelo por canal y seis segundos por contacto/canal. No es presupuesto ni franquicia de Meta. | Antes de C |
| D-005 | Receptor sincrónico en una transacción PostgreSQL por sobre; sin worker ni broker. Medir fixture límite antes de promover. | Antes de C |
| D-006 | C solo sintéticos, eliminar laboratorio al cerrar, sin backups de contenido ni texto en logs. Retención real, jurisdicción, base legal y purga monitorizada pendientes. | Laboratorio antes de C; resto antes de datos reales |
| D-008 | Sin cobros, pasarela ni renovación automática LeadFlow; suscripción futura independiente de factura Meta. | Antes de C, sin abrir facturación |

No cambiar approved_decisions ni desbloquear AUTOPILOT por estas propuestas. Una decisión pendiente no pasa a aprobada por aparecer en una tabla.

## 3. Piloto completo e incremento C

Objetivo futuro: consulta → conversación → vínculo/alta confirmados de prospecto → respuesta humana → seguimiento/pipeline. Cada empresa conserva sus activos y paga su consumo a Meta. LeadFlow no crea campañas.

**C (LF-037 propuesto):** esquema solo de laboratorio para contactos/alias BSUID, conversaciones, mensajes, recepción/estados e intentos; receptor firmado con clave sintética; bandeja y conversación de lectura; envío humano a transporte local simulated. Fixtures de dos organizaciones y roles reales; reproducir accepted/sent/delivered/read/failed, respuesta perdida y 131047/131056. C no crea ni vincula prospectos desde la bandeja: cualquier vínculo de fixture es explícito, sin endpoint de escritura.

El arnés configura canales sintéticos, no un botón que aparente conectar Meta. Las cuatro rutas de §8 se habilitan solo en laboratorio explícito en loopback; fuera de él responden 404 y no cargan claves/adaptadores. No se habilita desde navegador ni existe fallback a proveedor real. No migrar ni sembrar bases existentes.

**Fuera de C:** alta/desconexión oficial, tokens/activos reales, desafío GET de Meta, URL pública, vínculos comerciales nuevos, plantillas, coexistencia, medios, descargas, historial anterior, llamadas, grupos, mensajes programados, campañas, otros canales, pagos e IA que envía. Requieren otros contratos/PR.

Piloto real recomendado, pendiente de decisión: negocio propio como Direct Developer, un número, texto y sin coexistencia. No demuestra onboarding de terceros ni su pago directo. [Meta App Review](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review) distingue la excepción Direct Developer de Advanced access/revisión para servir a otras empresas; Tech Provider se evalúa aparte.

Owner LeadFlow no equivale a administrador Meta: meta_authorization_required si falta control externo. Servidor debe verificar negocio concedente, cuenta y número antes de activar. [Versiones oficiales](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/versions/) publican v5 además de v4; v2/v3 retiradas. La futura propuesta de alta seleccionará y probará versión explícita, sin afirmar que solo queda v4.

## 4. Identidad, esquema y permisos propuestos

Todas las relaciones comerciales contienen organization_id, RLS y FKs compuestas; runtime no es provisionador ni puede inventar asociaciones externas. Número externo asociado a un solo canal/organización/portafolio; el arnés crea esa asociación. Resolver organización desde ese registro, no desde el webhook. Para account_update, resolver por cuenta/portafolio verificados aunque no exista phone_number_id.

Contacto canónico UUID; alias único (organization_id,business_portfolio_id,bsuid). Una conversación por canal/contacto. wa_id, teléfono y parent_user_id opcionales, nunca claves de persona ni autorización. No unir teléfono con E.164 de un prospecto automáticamente, ni fusionar por nombre.

[BSUID oficial](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids/) tiene ámbito portafolio–usuario y puede regenerarse al cambiar teléfono. user_changed_number/user_changed_user_id con previous_user_id enlazan alias viejo/nuevo al mismo contacto solo dentro del ámbito verificado. Si falta el previo, el nuevo apunta a otro contacto o hay contradicción: conservar evento, identity_conflict y bloquear respuesta; ninguna fusión de prospectos. parent_user_id no autoriza uniones entre portafolios. Sin BSUID utilizable: identidad pendiente, visible sin envío en C.

Intento fija canal, portafolio, contacto y BSUID; cambiar alias invalida una admisión aún no iniciada. Futuro adaptador BSUID usa recipient y omite to: [Meta texto](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/text-messages) documenta que to prevalece si se envían ambos. C inspecciona payload local, no lo transmite.

Entidades propuestas: channel_connections (estado/epoch), channel_contacts, contact_aliases, conversations, messages, inbound_envelopes, message_status_events, outbound_attempts, usage_buckets y auditoría de metadatos. LF-037 presentará esquema SQL, permisos y migración aditiva antes de código; no fijar aquí un número de migración ni instalar tablas.

Unicidad de mensaje (channel_id,wamid), intento (organization_id,actor_id,idempotency_key) y vínculo intento/wamid dentro del canal. Auditoría sin texto, teléfonos, tokens ni payload crudo. event_timestamp separado de received_at. origin: simulated, provider_inbound, business_app_echo; último solo reconocido como unsupported en C, sin aparentar sincronización.

## 5. Recepción completa, firmada y atómica

POST /api/channels/whatsapp/webhook, sin sesión. X-Hub-Signature-256 = sha256=<64 hex>, HMAC-SHA256 sobre bytes originales, comparación constante, clave sintética de laboratorio; nunca cookies como firma. [Endpoint oficial](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint/) describe firma/lotes; [resumen oficial](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview/) documenta 3 MB, duplicados/desorden y reintentos no-200 hasta siete días.

Límites propios de C: 3 000 000 bytes durante lectura incluso sin Content-Length, application/json y UTF-8 estricto; profundidad máxima 32 y hasta 1 000 actualizaciones normalizadas entre todos los entry/changes/messages/statuses. Sin truncar para aceptar. Estructura validada antes de efectos; campos externos adicionales no conceden autoridad. Nada se ejecuta o descarga desde payload.

1. Recorrer todos los entry/changes. Firma válida no demuestra pertenencia de número.
2. Una transacción por sobre completo, incluidos efectos de organizaciones resueltas internamente. Función receptora confiable acotada, sin lectura global para runtime. Sin llamadas externas dentro. Fallo al final → rollback total y 503; no 200 parcial.
3. Deduplicar sobre por digest, mensaje por (channel_id,wamid) y proyección de estado por (channel_id,wamid,status). Conservar variantes de evidencia del mismo estado con timestamp/digest distintos sin duplicar proyección. Repetición confirmada da 200 sin repetir efectos. Sobre sintético y eventos se conservan en laboratorio, nunca en logs.
4. Cuenta/número desconocidos con firma válida: 200 tras registrar solo digest, tipo, fecha y contador, sin teléfonos, nombres ni contenido. C limita cuarentena a 1 000 digests; al llenarse incrementa contador agregado en la misma transacción. Si registrar eso falla: 503. No crear canal/contacto/prospecto.
5. Tipo no admitido: evidencia y marcador unsupported, sin descargas. Identidad contradictoria: cuarentena dentro de organización, sin unión automática. Producción necesitará política propia de retención.

200 JSON {status:true,requestId} solo después del commit. Errores: 400 MALFORMED_WEBHOOK (JSON/UTF-8/estructura), 401 INVALID_SIGNATURE, 413 BODY_TOO_LARGE (bytes/profundidad/número), 415 UNSUPPORTED_MEDIA_TYPE, 503 WEBHOOK_PERSISTENCE_FAILED; sobre común §8 sin eco de entrada. No inventar timeout contractual Meta; medir latencia. Procesamiento sincrónico C no supone infraestructura real validada.

## 6. Despacho, entrega e incertidumbre

dispatch_state: prepared | attempting | accepted | rejected | unknown. delivery_state: none | sent | delivered | read | failed. accepted nunca significa entregado. [Webhook oficial de estados](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status) distingue sent/delivered/read/failed y biz_opaque_callback_data; failed puede llegar después de aceptación.

| Evidencia | Proyección |
|---|---|
| Reserva sin inicio | prepared / none |
| Inicio único durable | attempting / none |
| Acuse con wamid verificado | accepted; no pisar entrega ya observada |
| Rechazo definitivo sin aceptación | rejected / failed, error tipado |
| Respuesta perdida o efectos no confirmables | unknown, conservar consumo/evidencia |
| sent/delivered/read correlacionado | accepted y estado observado; resuelve unknown sin reenviar |
| failed correlacionado sin entrega/lectura | accepted / failed si el webhook válido aporta wamid del intento; resuelve unknown sin inventar sent. Un rechazo HTTP definitivo sin esa aceptación sigue rejected / failed |
| failed contradictorio con delivered/read | Preservar entrega/lectura y aviso delivery_conflict, nunca afirmar «no entregado» |

Conservar historia completa y timestamps del proveedor, no orden de recepción. Evidencia positiva read > delivered > sent; permitir saltos sin inventar eventos intermedios. failed anterior a entrega/lectura queda en historia; posterior o simultáneo marca conflicto. sent frente a failed sin entrega: manda timestamp mayor; empate favorece failed y conflicto. No borrar pruebas para reconciliar. Eventos futuros más de cinco minutos respecto del reloj de base quedan en cuarentena temporal, sin abrir ventana ni actualizar proyección; revisión/reprocesamiento explícito, no job automático C.

Persistir attempt_id UUID antes del POST y poner sus 36 caracteres, sin PII, en biz_opaque_callback_data. Límite interno propuesto 512, pero C solo emite UUID de 36; no afirmar que se verificó aquí el máximo externo. Correlación exige callback exacto y canal/portafolio/destinatario compatibles. failed puede omitir destinatario: usar asociación confiable canal/intento; destinatario contradictorio o wamid ligado a otro intento → cuarentena, no reconciliar. Sin callback, usar solo wamid previamente conocido del canal; si tampoco existe, evento huérfano que se reevalúa al registrar acuse.

Webhook puede ganar a HTTP: adjuntar wamid al mismo intento con operación condicional única; acuse tardío no regresa estado. No asumir idempotencia externa ni exactly-once. Sin evidencia, unknown sigue incierto: observar al menos siete días desde intento; después observation_expired=true y revisión, sin inferir fracaso, devolver cuota ni reenviar. Evidencia tardía retenida aún se procesa. C bloquea reenvío sustituto mientras unknown; repetir la clave solo reutiliza/consulta. Futuro reintento manual con nueva clave necesita contrato y aviso de posible duplicación.

[account_update](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/account_update/) notifica cambios de permisos. PARTNER_REMOVED verificado o error de credencial clasificado → reconnect_required e incremento epoch. Nunca reactivar por pago/estado de mensaje. Invalidar preparados del epoch anterior. Inicio y revocación compiten por escritura condicional del canal: si ganó inicio, no declarar que se retiró una llamada ya autorizada. En vuelo conserva incertidumbre/evidencia; cancelación externa no se demuestra en C.

## 7. Ventana, texto y cuota C propuesta

Texto 1..4 096 puntos Unicode, sin NUL ni sustitutos sueltos; sin normalizar/recortar silenciosamente. Cuerpo API máximo 32 768 bytes en streaming; renderizar texto inerte. [Meta texto](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/text-messages) fija 4 096 caracteres; conteo/rechazos anteriores son nuestra concreción C.

Ventana C = último mensaje entrante validado de usuario +24 h, event_timestamp y clock_timestamp() de PostgreSQL. No renuevan estados/salientes ni recepción de mensaje atrasado. Exigir now < expires_at después de esperar bloqueos en admisión y otra vez al registrar inicio único. Llamadas quedan fuera de C; no convertir a plantilla. [Meta servicio](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages) describe ventana; 131047 → MESSAGING_WINDOW_CLOSED.

[Meta límite por par](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#rate-limits): un mensaje cada seis segundos, 131056 al exceder. C no implementa ráfagas prestadas; 131056 → PROVIDER_RATE_LIMITED sin reenvío automático. Error posterior al intento no prueba que la llamada nunca salió.

Propuesta D-004: 20 unidades/canal/día UTC y una en vuelo/canal, reserva atómica con intento/idempotencia/auditoría y separación de seis segundos por par. Revalidar membresía, canal/epoch, identidad, ventana y cuota tras bloqueos. Intento conserva bucket original al cambiar día; repetición no consume otra unidad. Registrar inicio consume definitivamente unidad C incluso en failed/unknown. Solo devolver por cancelación confirmada antes de inicio, si la base confirma devolución. Cerrar exclusión de vuelo no devuelve unidad ni permite segundo envío del intento. Unknown conserva consumo pero no bloquea todas las otras conversaciones; plazo por par desde inicio. No confundir cuota con presupuesto/factura Meta.

## 8. Cuatro contratos HTTP C, no instalados

Futuros esquemas Zod con dependencia existente: entrada API estricta, UUID canónico, cadenas acotadas y fechas UTC ISO-8601. No aceptar role, actor, org, recipient, channel, provider o simulate en cuerpo. ID inválido/ajeno → 404 genérico; sesión ausente/expirada → 401. Membresía vigente en cada operación. Owner/admin/sales leen/responden; solo arnés configura. POST autenticado exige Origin confiable, JSON y límite de bytes.

Todas las respuestas JSON llevan requestId UUID de servidor y Cache-Control:no-store. Error común {code,message,requestId,attemptId}, attemptId UUID propio o null, sin contenido ni error crudo SQL/Meta. idempotencyKey de entrada no es requestId de respuesta.

Tipos (campos obligatorios, null solo donde se declara):

- Contact = {id:UUID,displayName:string|null,identityState:ready|pending|conflict}; nombre máximo 256 puntos, nunca inventado.
- Conversation = {id:UUID,channelId:UUID,contact:Contact,createdAt:UTC,windowExpiresAt:UTC|null,channelState:ready|reconnect_required|disconnected,simulated:true}; ready sintético no significa conectado a Meta.
- Attempt = {id:UUID,dispatchState:enum §6,deliveryState:enum §6,deliveryConflict:boolean,observationExpired:boolean,createdAt:UTC,simulated:true}.
- Message = {id:UUID,conversationId:UUID,direction:inbound|outbound,text:string|null,type:text|unsupported,eventAt:UTC,recordedAt:UTC,attempt:Attempt|null,simulated:true}; texto null para unsupported, sin callback/BSUID/payload secreto.
- Quota = {dayUtc:YYYY-MM-DD,limit:20,used:entero 0..20,remaining:entero 0..20}; día actual del servidor y canal de conversación.

| Ruta | Entrada | Éxito |
|---|---|---|
| POST /api/channels/whatsapp/webhook | Firma/sobre §5, sin sesión | 200 {status:true,requestId} tras commit completo |
| GET /api/organizations/:org/conversations | Query {limit?:decimal entero 1..50,cursor?:base64url hasta 2 048 bytes}, default 20, sin campos extra | 200 {items:Conversation[],nextCursor:string|null,requestId} |
| GET /api/organizations/:org/conversations/:conversation/messages | Misma query, org/conversación autorizados | 200 {items:Message[],nextCursor:string|null,conversation:Conversation,quota:Quota,requestId} |
| POST /api/organizations/:org/conversations/:conversation/messages | Estricto {idempotencyKey:UUID,text:string}, límites §7 | 201 nuevo conocido; 200 repetición conocida; 202 incierto: {message:Message,attempt:Attempt,quota:Quota,warningCode:SEND_RESULT_UNKNOWN|null,requestId} |

En 202 warningCode=SEND_RESULT_UNKNOWN; 200/201 null. Un éxito acredita registro, no entrega. Rechazo del transporte usa error tipado con attemptId si se confirmó su registro; la UI puede leerlo. No confirmar registro → 503 RESULT_NOT_CONFIRMED, conservar clave. Escenarios de fallo solo desde arnés, no flags de usuario.

Idempotencia (org,actor,key), hash de versión v1.1, conversación, canal/epoch, BSUID y texto exacto. Repetición autorizada consulta intento primero y compara contra destino original almacenado, no alias mutable; mismo texto/conversación devuelve resultado sin enviar ni consumir. Otra conversación/texto con misma clave →409. Si perdió membresía no revela intento. Doble clic concurrente: un solo ganador de base y mismo attempt.id.

Paginación C: conversaciones por created_at DESC,id DESC (creación, no actividad); mensajes por recorded_at DESC,id DESC (recepción, no hora afirmada por emisor), fechas inmutables con precisión completa. Cursor base64url firmado HMAC con clave sintética distinta de webhook: {v:1,org,actor,recurso,conversation|null,limit,after:[timestamp,id],upperSequence,expiresAt}. Publicación asigna secuencia por organización bajo bloqueo retenido hasta commit; captura de primera página/upperSequence toma ese mismo bloqueo para excluir inserciones no confirmadas. Páginas siguientes filtran sequence<=upperSequence y keyset estricto. Nuevos mensajes aparecen al refrescar; estados pueden actualizarse, no se promete snapshot histórico. Expira a los 15 minutos de reloj de base sin renovar al avanzar; alterado/ajeno/vencido →422 INVALID_CURSOR. Revalidar sesión aunque cursor válido.

| HTTP | Códigos |
|---|---|
| Webhook | Los definidos en §5; sesión no sustituye firma |
| 401 | UNAUTHENTICATED |
| 404 | NOT_FOUND para inaccesible/ajeno/ID inválido o laboratorio deshabilitado |
| 409 | IDEMPOTENCY_CONFLICT, CHANNEL_NOT_READY, RECONNECT_REQUIRED, IDENTITY_NOT_READY, MESSAGING_WINDOW_CLOSED, SEND_REJECTED |
| 422 | INVALID_INPUT o INVALID_CURSOR, sin eco del valor |
| 429 | LOCAL_QUOTA_EXCEEDED, CHANNEL_BUSY, PAIR_RATE_LIMITED o PROVIDER_RATE_LIMITED; Retry-After entero calculado, seis segundos si proveedor no concreta; no programar retry |
| 413/415 | BODY_TOO_LARGE / UNSUPPORTED_MEDIA_TYPE, sin intento nuevo |
| 503 | SERVICE_UNAVAILABLE solo para fallo previo confirmado sin efectos; RESULT_NOT_CONFIRMED cuando efectos inciertos |

UI mantiene organización/rol/destinatario y etiqueta simulated visibles. Confirmación humana distinta de IA. Aplicar respuestas solo a su org/conversación y si no son anteriores al estado ya mostrado. Cambio de conversación invalida aplicación de respuestas, no borra intentos. Cuota del día nuevo puede ser menor; no usar máximo indiscriminado. 202/503 incierto conserva texto/clave y muestra «Resultado sin confirmar»; lectura/repetición de misma clave nunca inicia otro envío. Foco/borrador sobreviven a errores, móvil y teclado; nada de «No se envió» sin evidencia.

## 9. Puertas de conexión, custodia y costes reales

| Material futuro | Custodio/condición propuesta |
|---|---|
| Secreto app Meta | Operador LeadFlow, gestor de secretos servidor aún sin elegir, fuera de UI/Git/tablas comerciales |
| Token del negocio | Concesión del titular, cifrado servidor y mínimo permiso/activos verificados; probar revocación/reautorización |
| Token de verificación webhook | Operador, aleatorio separado; solo desafío de alta, no firma POST |
| PIN de registro/dos pasos | Lo elige y conserva titular en flujo oficial; no generar/cambiar/guardar silenciosamente por LeadFlow |
| Claves C | Sintéticas efímeras para firma/cursor, sin acceso externo; destruir al cerrar laboratorio |

Antes del alta: custodios, acceso mínimo, rotación/revocación y recuperación probados para cada material. No asumir token perpetuo ni admitir dos secretos de firma sin contrato/evidencia específicos. Validez desconocida → fallo cerrado y reconexión. Hoy no generar ningún secreto, ni siquiera sintético.

[Alta Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider) tiene flujo y medio de pago cliente que C no prueba. No compartir crédito ni adelantar cargos. Registrar titular, portafolio, cuenta y número aprobados y evidencia de control, no inferirlos del rol local.

Propuesta: excluir coexistencia también del primer piloto real. No migrar/borrar/desconectar un número usado en app sin consentimiento. Si hace falta, parar esa selección y proponer contrato de historial, smb_message_echoes y límites. [Meta coexistencia](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users) no se satisface con un enum origin; C reconoce eco como unsupported sin simular historial sincronizado.

[Precios oficiales consultados](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing): desde octubre de 2026 servicio cobra por mensaje entregado, primeros 1 000/mes/número sin cargo. La página vigente describe ventana gratuita de punto de entrada CTWA de hasta siete días con condiciones; no fijar la antigua cifra de 72 h ni confundir gratuidad con permiso de texto fuera de ventana de atención. UI futura: «Esta respuesta puede generar un cargo de Meta a tu empresa». Tarifas por mercado/categoría fechadas, no factura calculada desde cuota local.

Coste LeadFlow, factura Meta y presupuesto publicitario separados. Sin suscripción, pasarela o renovación automática aprobadas; pagar no reautoriza canal. Antes de primer envío real: máximo de envíos, destinatarios, horario y presupuesto expreso, aunque pueda aplicar franquicia. Retención real de mensajes/sobres, jurisdicción, privacidad, purga, restauración y supervisión de webhooks fallidos siguen pendientes. Borrar laboratorio no prueba cumplimiento productivo.

## 10. Matriz futura, no ejecutada

| ID | Caso C | Evidencia requerida |
|---|---|---|
| C01 | Dos org/tres roles, ID/cursor/rol falsificado | RLS y autorización sin cruce |
| C02 | Firma/UTF-8/JSON/tamaño/profundidad inválidos | Rechazo sin efectos/log sensible |
| C03 | Varios entry/changes/org y fallo al final | Commit completo una vez o rollback 503 |
| C04 | Duplicados concurrentes/variantes de estado | Un mensaje/proyección con historia íntegra |
| C05 | Desconocido con firma válida/cuarentena llena | 200 metadatos acotados, cero canal/contenido nuevo |
| C06 | sent→failed, read adelantado, failed tras entrega | Historia, precedencia/conflicto en todos los órdenes |
| C07 | HTTP perdido, callback tardío, webhook antes de acuse/reinicio | Mismo intento, unknown resuelto solo con evidencia, cero segundo envío |
| C08 | Siete días sin prueba, evento tardío/callback contradictorio | Sin fracaso/refund inventados; correlación o cuarentena |
| C09 | BSUID sin teléfono, ambos cambios de identidad/alias en conflicto | Identidad conservada o bloqueo, no fusión de prospectos |
| C10 | parent_user_id y otro portafolio; payload BSUID | Sin unión cruzada, recipient y sin to |
| C11 | PARTNER_REMOVED/error token compiten con inicio | Epoch/corte atómico, conservar efecto autorizado |
| C12 | Mensaje atrasado/futuro, ventana vence tras bloqueos, 131047 | Ventana por evento y sin inicio local no autorizado |
| C13 | 4096/4097 puntos, emoji/NUL/sustitutos y cuerpo sin longitud | Texto inerte y límites exactos |
| C14 | Claves simultáneas/reutilizadas, cambio alias/membresía | Un intento/cuota o conflicto/denegación sin filtración |
| C15 | Cambio día, cuota concurrente, devolución perdida, 131056 | Límites atómicos, consumo incierto conservado, sin retry |
| C16 | Páginas con inserciones en vuelo/cursor alterado | Sin omisión/duplicado del conjunto publicado |
| C17 | Lecturas antiguas, cambio org/conversación/día, doble clic | Sin sobrescritura ni destinatario equivocado |
| C18 | Móvil/teclado/axe y error de confirmación | Foco/borrador/clave preservados; simulación visible |
| C19 | Laboratorio deshabilitado o transporte real solicitado | 404/fallo cerrado, cero red/gasto/secreto externo |
| C20 | Tipo no soportado/eco de app | Unsupported, sin ejecutar/descargar/fingir sincronización |

PostgreSQL descartable con roles separados y navegador contra servidor real; transporte local instrumentado. Inyectar pérdida/orden de respuestas sin sustituir autorización/persistencia. Medir memoria/latencia/contención del sobre límite para D-005. Estos casos no prueban custodia efectiva, permisos Meta, red productiva, factura, entrega ni cancelación externa.

## 11. Secuencia y evidencia

A. PR #32/actualización local ya completados; no conectan WhatsApp.

B. Revisar v1.1 de LF-036 y decidir solo integración documental. No autoaprobar esta corrección.

C. Tras §1–2, reservar LF-037 con rutas propias, proponer SQL/permisos antes del código y autorizar laboratorio; implementar solo §3 en DRAFT y confirmar CI del SHA final. Mencionar LF-037 no crea reserva.

D. Otra propuesta de alta/adaptador/custodia/desconexión, modo y versión explícitos; después resolver §9 y autorización acotada para probar recepción/respuesta humana real. Autoservicio de terceros requiere validación adicional.

Comprobaciones ejecutadas en [spec LF-036](../specs/LF-036.md) y PR ligadas al candidato. Solo cuatro documentos; PRODUCT/PRD/DECISIONS/BACKLOG sin edición. Ningún C01–C20, migración o API Meta ejecutados: se consultó documentación pública. La propuesta corregida no concede permiso de implementación ni merge.
