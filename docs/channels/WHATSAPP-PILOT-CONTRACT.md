# LeadFlow — propuesta de WhatsApp y laboratorio offline

Versión 1.3 propuesta. LF-036, ChatGPT; corrección 2026-12-13 (America/Lima), fuentes Meta consultadas el 2026-12-10. Sustituye v1.2, no los requisitos aprobados del producto.

## 1. Autoridad y condiciones de entrada

Base ed96774d0408b21b4358d5fae36c9c4be1eeaac1, merge real de PR #32. Reserva y spec anteriores al contrato; cuatro rutas en la [spec LF-036](../specs/LF-036.md). Claude revisó v1.0/v1.1/v1.2, última en 5f7e3da678; esta corrección requiere revisión de su delta. Presupuesto de esta tarea USD 0 / S/ 0. Sin código, migraciones, secretos, servicios, mensajes, pagos, despliegue ni merge autorizados. La instalación local no se modifica. IA y AUTOPILOT no envían; BACKLOG sigue intacto con execution_enabled=false.

Tres puertas distintas:

1. Integrar esta propuesta requiere autorización de merge y solo integra documentación.
2. Implementar C requiere revisión independiente de v1.3, aprobación expresa de contratos/esquema/permisos y de las enmiendas compartidas siguientes, reserva LF-037 y autorización de migraciones en laboratorio descartable. No se presumen dependencias nuevas.
3. Conectar un piloto real requiere otra propuesta y autorización de activos, proveedor, custodia, privacidad, operación, destinatarios, cuotas y presupuesto. C y su merge no abren esta puerta.

## 2. Enmiendas propuestas, todavía no aprobadas

PRODUCT/PRD/DECISIONS siguen vigentes y fuera de esta reserva. El siguiente trabajo documental debe cubrir sus rutas y registrar fecha, propietario y candidato aprobado antes de escribir código.

| Documento/decisión | Concreción propuesta | Puerta |
|---|---|---|
| PRODUCT, exclusión de conectores | Ampliación WhatsApp oficial: recepción y respuesta de texto exclusivamente humana; primero simulación offline. Sin campañas, scraping, masivos ni automatización de IA. | Antes de C |
| PRD nuevo R11 | Canal aislado por organización; identidad con teléfono opcional; recepción firmada/durable; bandeja paginada; envío humano idempotente local; estados e incertidumbre conforme a v1.3. C simula transporte y no conecta Meta. | Antes de C |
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

El arnés configura canales sintéticos, no un botón que aparente conectar Meta. Configuración propuesta, evaluada en servidor al arrancar antes de cargar claves/adaptadores: WHATSAPP_LAB_ENABLED ausente o exactamente false deshabilita las cuatro rutas (§8), que responden 404; valor distinto de true/false provoca error de configuración sin imprimir valores. Con true exigir LEADFLOW_RUNTIME_MODE exactamente local-lab y APP_ORIGIN http con IP literal 127.0.0.1 o [::1], puerto válido y sin usuario/contraseña, ruta distinta de /, query ni fragmento. Origen no literal/externo, modo ausente/distinto o configuración incompleta → fallo de arranque, no fallback. Son variables de servidor leídas en tiempo de ejecución, no NEXT_PUBLIC ni valores fijados en next.config para incrustarlos en el bundle.

NODE_ENV no participa en esta autorización: un build optimizado y next start locales son compatibles con C. [La CLI de Next.js](https://nextjs.org/docs/app/api-reference/cli/next) distingue build/start de dev; su modo de compilación no demuestra que exista un despliegue externo. Mantener pruebas de navegador sobre next build + next start, sin forzar NODE_ENV no estándar ni cambiar a next dev para esquivar la guarda. El mismo artefacto compilado debe permitir pruebas separadas con flag deshabilitado y con configuración local válida, y rechazar al arrancar la configuración insegura, aunque NODE_ENV sea production.

El lanzador de laboratorio debe enlazar el socket únicamente a la IP loopback configurada y comprobar dirección/puerto efectivos del proceso que lanzó antes de empezar las pruebas; Host, Origin y cabeceras forwarded no demuestran procedencia ni habilitan nada. No exponer túneles/proxy públicos: estos marcadores no certifican por sí solos el aislamiento de cualquier infraestructura. El arnés verificará además base sintética propia con guardas de destino antes de migrar. C probará flags/modo/origen/bind y Host falsificado. No se cambia ninguna variable ni se levanta un laboratorio en LF-036.

**Fuera de C:** alta/desconexión oficial, tokens/activos reales, desafío GET de Meta, URL pública, vínculos comerciales nuevos, plantillas, coexistencia, medios, descargas, historial anterior, llamadas, grupos, mensajes programados, campañas, otros canales, pagos e IA que envía. Requieren otros contratos/PR.

Piloto real recomendado, pendiente de decisión: negocio propio como Direct Developer, un número, texto y sin coexistencia. No demuestra onboarding de terceros ni su pago directo. [Meta App Review](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review) distingue la excepción Direct Developer de Advanced access/revisión para servir a otras empresas; Tech Provider se evalúa aparte.

Owner LeadFlow no equivale a administrador Meta: meta_authorization_required si falta control externo. Servidor debe verificar negocio concedente, cuenta y número antes de activar. [Versiones oficiales](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/versions/) publican v5 además de v4; v2/v3 retiradas. La futura propuesta de alta seleccionará y probará versión explícita, sin afirmar que solo queda v4.

## 4. Identidad, esquema y permisos propuestos

Todas las relaciones comerciales contienen organization_id, RLS y FKs compuestas; runtime no es provisionador ni puede inventar asociaciones externas. Número externo asociado a un solo canal/organización/portafolio; el arnés crea esa asociación. Resolver organización desde ese registro, no desde el webhook. Cuenta externa registrada pertenece a una sola organización en C, aunque tenga varios canales. Para account_update y estados sin metadata/phone_number_id, resolver primero entry.id contra la cuenta verificada; para estados, resolver después wamid o attempt_id ya ligado a un canal de esa misma cuenta. Nunca elegir el primer canal ni inferirlo por teléfono. Identificadores que discrepan → conflicto sin efectos comerciales. Cuenta conocida sin correlación → evento huérfano de esa cuenta, durable y acotado por el sobre; no se trata como cuenta/número desconocido ni se publica en una conversación hasta reconciliar. Cuenta no registrada → cuarentena de desconocidos (§5). Reintentar correlación cuando llegue el acuse o evidencia válida, dentro de la misma cuenta.

Contacto canónico UUID; alias único (organization_id,business_portfolio_id,bsuid). Una conversación por canal/contacto. wa_id, teléfono y parent_user_id opcionales, nunca claves de persona ni autorización. No unir teléfono con E.164 de un prospecto automáticamente, ni fusionar por nombre.

[BSUID oficial](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids/) tiene ámbito portafolio–usuario y puede regenerarse al cambiar teléfono. user_changed_number/user_changed_user_id con previous_user_id enlazan alias viejo/nuevo al mismo contacto solo dentro del ámbito verificado. Si falta el previo, el nuevo apunta a otro contacto o hay contradicción: conservar evento, identity_conflict y bloquear respuesta; ninguna fusión de prospectos. parent_user_id no autoriza uniones entre portafolios. Sin BSUID utilizable: identidad pendiente, visible sin envío en C.

Intento fija canal, portafolio, contacto y BSUID; cambiar alias invalida una admisión aún no iniciada. Futuro adaptador BSUID usa recipient y omite to: [Meta texto](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/text-messages) documenta que to prevalece si se envían ambos. C inspecciona payload local, no lo transmite.

Entidades propuestas: channel_connections (estado/epoch), channel_contacts, contact_aliases, conversations, messages, inbound_envelopes, message_status_events, outbound_attempts, usage_buckets y auditoría de metadatos. LF-037 presentará esquema SQL, permisos y migración aditiva antes de código; no fijar aquí un número de migración ni instalar tablas.

Unicidad de mensaje (channel_id,wamid), intento (organization_id,actor_id,idempotency_key) y vínculo intento/wamid dentro del canal. Auditoría sin texto, teléfonos, tokens ni payload crudo. event_timestamp separado de received_at. origin: simulated, provider_inbound, business_app_echo; último solo reconocido como unsupported en C, sin aparentar sincronización.

## 5. Recepción completa, firmada y atómica

POST /api/channels/whatsapp/webhook, sin sesión. X-Hub-Signature-256 = sha256=<64 hex>, HMAC-SHA256 sobre bytes originales, comparación constante, clave sintética de laboratorio; nunca cookies como firma. [Endpoint oficial](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint/) describe firma/lotes; [resumen oficial](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview/) documenta 3 MB, duplicados/desorden y reintentos no-200 hasta siete días.

Límites propios de C: 3 000 000 bytes durante lectura incluso sin Content-Length, application/json y UTF-8 estricto; profundidad máxima 32 y hasta 1 000 actualizaciones normalizadas entre todos los entry/changes/messages/statuses. Sin truncar para aceptar. Estructura validada antes de efectos; campos externos adicionales no conceden autoridad. Nada se ejecuta o descarga desde payload. Son restricciones experimentales propuestas para sintéticos, no límites de validez de Meta: un lote externo legítimo podría exceder profundidad/número y recibir 413 hasta agotar reintentos, perdiéndose. Ese riesgo no se acepta para producción ni por el propietario mediante esta propuesta. C medirá ambos bordes y demostrará rechazo total, sin 200 parcial; antes de cualquier conexión real debe revisarse capacidad/contrato de recepción o persistencia alternativa, sin asumir que subir el límite lo resuelve.

1. Recorrer todos los entry/changes. Firma válida no demuestra pertenencia de número. Aplicar resolución de cuenta/canal de §4 a cada estado, admitiendo metadata y callback ausentes; no rellenarlos artificialmente en fixtures.
2. Una transacción por sobre completo, incluidos efectos de organizaciones resueltas internamente. Función receptora confiable acotada, sin lectura global para runtime. Sin llamadas externas dentro. Fallo al final → rollback total y 503; no 200 parcial.
   Resolver al principio solo propone el conjunto a bloquear: después de adquirir bloqueos en el orden de §8, releer asociación cuenta/canal/organización, estado y epoch, y aplicar las reglas al estado vigente antes de modificar proyecciones. Si cambió la pertenencia o el conjunto de recursos, rollback sin efectos y 503 para nueva resolución; nunca tomar más bloqueos fuera de orden ni usar la asociación antigua. Un canal revocado sigue admitiendo evidencia histórica de intentos de su asociación original y conserva mensajes según el contrato; esa evidencia no reactiva el canal ni autoriza nuevos envíos. PARTNER_REMOVED se procesa idempotentemente sobre el estado actual. Revalidar epoch no significa descartar un delivered/failed de un intento anterior al corte; conservar su vínculo inmutable y la historia. SQL y permisos de LF-037 deben demostrar ambas carreras.
3. Deduplicar sobre por digest, mensaje por (channel_id,wamid) y proyección de estado por (channel_id,wamid,status). Conservar variantes de evidencia del mismo estado con timestamp/digest distintos sin duplicar proyección. Repetición confirmada da 200 sin repetir efectos. Sobre sintético y eventos se conservan en laboratorio, nunca en logs.
4. Cuenta no registrada, o número explícito desconocido sin correlación compatible con un canal de cuenta conocida: 200 tras registrar solo digest, tipo, fecha y contador, sin teléfonos, nombres ni contenido. No confundir estado de cuenta conocida sin metadata/correlación con este caso: se conserva como huérfano según §4. C limita cuarentena de desconocidos a 1 000 digests; al llenarse incrementa contador agregado en la misma transacción. Si registrar eso falla: 503. No crear canal/contacto/prospecto.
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

Conservar historia completa y timestamps del proveedor, no orden de recepción. Evidencia positiva read > delivered > sent; permitir saltos sin inventar eventos intermedios. failed anterior a entrega/lectura queda en historia; posterior o simultáneo marca conflicto. sent frente a failed sin entrega: manda timestamp mayor; empate favorece failed y conflicto. No borrar pruebas para reconciliar. Eventos futuros más de cinco minutos respecto del reloj de base quedan en cuarentena temporal, sin abrir ventana ni actualizar proyección; solo el arnés confiable C puede revisar/reprocesar con auditoría y reloj de base, nunca antes de resultar temporalmente admisibles. No hay endpoint, botón, worker ni job de reprocesamiento en C; conservación sola no implica procesamiento posterior automático.

Persistir attempt_id UUID antes del POST y poner sus 36 caracteres, sin PII, en biz_opaque_callback_data. Límite interno propuesto 512, pero C solo emite UUID de 36; no afirmar que se verificó aquí el máximo externo. Correlación exige callback exacto cuando exista y cuenta/canal/portafolio/destinatario compatibles. failed puede carecer de destinatario, metadata y callback: resolver por cuenta verificada y wamid ligado previamente al intento, sin exigir esos campos. Si callback existe, su intento debe pertenecer a esa cuenta/canal y coincidir con cualquier wamid ya conocido. Datos contradictorios → cuarentena, no reconciliar. Si faltan callback y vínculo wamid, conservar huérfano de cuenta hasta evidencia; una respuesta HTTP perdida más failed sin correlación suficiente puede quedar incierta indefinidamente, no se promete resolverla.

Matiz de fuente comprobado el 2026-12-10: la referencia genérica de estados condiciona callback a haberlo enviado, pero su ejemplo failed no lo incluye; no asumir garantía de presencia en failed. La página consultada SÍ incluye metadata en ese ejemplo; no confirma la afirmación de la revisión de que siempre se omite. La tolerancia propuesta a metadata ausente es defensiva y se prueba como tal, no se atribuye a una omisión universal documentada por Meta.

Webhook puede ganar a HTTP: adjuntar wamid al mismo intento con operación condicional única; acuse tardío no regresa estado. No asumir idempotencia externa ni exactly-once. Sin evidencia, unknown sigue incierto: observar al menos siete días desde intento; después observation_expired=true y revisión, sin inferir fracaso, devolver cuota ni reenviar. Evidencia tardía retenida aún se procesa. Repetir clave solo reutiliza/consulta, nunca envía de nuevo.

Política C propuesta explícita para unknown: al persistir ese resultado se libera atómicamente la exclusión de vuelo del canal, conservando unidad consumida y evidencia. Si la base no confirma la operación, no presumir liberación: el arnés debe consultar/reconciliar estado antes de continuar. Otras conversaciones pueden enviar cuando cuota y separación lo permitan. La conversación afectada bloquea TODOS los nuevos envíos desde UI, no solo textos idénticos, y muestra «Hay un envío sin confirmar; el laboratorio requiere revisión». No bloquearla automáticamente siete días: el arnés confiable puede marcar como revisados los intentos inciertos concretos tras confirmación humana del aviso de posible duplicación, con IDs/actor/fecha auditados, sin afirmar fracaso, resolver unknown o devolver cuota. Eso habilita nuevas acciones humanas con claves nuevas; nunca reenvía el intento ni reutiliza su clave. Un unknown posterior exige otra revisión. La llegada de evidencia resolutiva también levanta el bloqueo si no queda ninguno sin revisar/resolver. No añadir ruta pública de revisión en C; es una limitación experimental que necesita una salida operativa distinta antes del piloto.

Limitación C explícita: si no se confirma la persistencia de unknown y la exclusión sigue en vuelo, queda bloqueado TODO ese canal, incluidas otras conversaciones, hasta que el arnés consulte y reconcilie el intento de forma durable. El cliente no puede declarar liberación ni el arnés borrar la exclusión por tiempo transcurrido. Antes del piloto se requiere otro contrato revisado de reserva con vencimiento, fencing y recuperación/reconciliación operativa; que venza un plazo nunca demuestra por sí solo que no hubo envío ni justifica reenviar o devolver consumo. Esto no implementa una reserva productiva en C.

[account_update](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/account_update/) notifica cambios de permisos. PARTNER_REMOVED verificado o error de credencial clasificado → reconnect_required e incremento epoch. Nunca reactivar por pago/estado de mensaje. Invalidar preparados del epoch anterior. Inicio y revocación compiten por escritura condicional del canal: si ganó inicio, no declarar que se retiró una llamada ya autorizada. En vuelo conserva incertidumbre/evidencia; cancelación externa no se demuestra en C.

## 7. Ventana, texto y cuota C propuesta

Texto 1..4 096 puntos Unicode, sin NUL ni sustitutos sueltos; sin normalizar/recortar silenciosamente. Cuerpo API máximo 65 536 bytes en streaming, incluyendo claves JSON, espacios y escapes; renderizar texto inerte. Admite 4 096 emojis escritos como pares de escapes JSON (unos 49 KiB), y se probará ese borde; una representación con exceso de espacios aún puede dar 413 aunque el texto decodificado sea válido. [Meta texto](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/text-messages) fija 4 096 caracteres sin precisar aquí unidad Unicode: conteo/rechazos son concreción C; compatibilidad con límite real debe verificarse antes del piloto, sin afirmarla a partir de puntos de código.

Ventana C = último mensaje entrante validado de usuario +24 h, event_timestamp y clock_timestamp() de PostgreSQL. No renuevan estados/salientes ni recepción de mensaje atrasado. Exigir now < expires_at después de esperar bloqueos en admisión y otra vez al registrar inicio único. Llamadas quedan fuera de C; no convertir a plantilla. [Meta servicio](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages) describe ventana; 131047 → MESSAGING_WINDOW_CLOSED.

[Meta límite por par](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform#rate-limits): un mensaje cada seis segundos, 131056 al exceder. C no implementa ráfagas prestadas; 131056 → PROVIDER_RATE_LIMITED sin reenvío automático. Error posterior al intento no prueba que la llamada nunca salió.

Propuesta D-004: 20 unidades/canal/día UTC y una en vuelo/canal, reserva atómica con intento/idempotencia/auditoría y separación de seis segundos por par. Revalidar membresía, canal/epoch, identidad, ventana, revisión de unknown en esa conversación (§6) y cuota tras bloqueos. Intento conserva bucket original al cambiar día; repetición no consume otra unidad. Registrar inicio consume definitivamente unidad C incluso en failed/unknown. Solo devolver por cancelación confirmada antes de inicio, si la base confirma devolución. Cerrar exclusión de vuelo no devuelve unidad ni permite segundo envío del intento; unknown libera vuelo solo con persistencia confirmada, no bloquea otras conversaciones y su conversación sigue la revisión de §6. Plazo por par desde inicio. No confundir cuota con presupuesto/factura Meta.

## 8. Cuatro contratos HTTP C, no instalados

Futuros esquemas Zod con dependencia existente: entrada API estricta, UUID canónico, cadenas acotadas y fechas UTC ISO-8601. No aceptar role, actor, org, recipient, channel, provider o simulate en cuerpo. ID inválido/ajeno → 404 genérico; sesión ausente/expirada → 401. Membresía vigente en cada operación. Owner/admin/sales leen/responden; solo arnés configura. POST autenticado exige Origin confiable, JSON y límite de bytes.

Todas las respuestas JSON llevan requestId UUID de servidor y Cache-Control:no-store. Error común {code,message,requestId,attemptId}, attemptId UUID propio o null, sin contenido ni error crudo SQL/Meta. idempotencyKey de entrada no es requestId de respuesta.

Tipos (campos obligatorios, null solo donde se declara):

- Contact = {id:UUID,displayName:string|null,identityState:ready|pending|conflict}; nombre máximo 256 puntos, nunca inventado.
- Conversation = {id:UUID,channelId:UUID,contact:Contact,createdAt:UTC,windowExpiresAt:UTC|null,channelState:ready|reconnect_required|disconnected,outcomeReviewRequired:boolean,simulated:true}; ready sintético no significa conectado a Meta. outcomeReviewRequired aplica bloqueo de nuevos envíos §6, no impide leer ni consultar mismo intento.
- Attempt = {id:UUID,dispatchState:enum §6,deliveryState:enum §6,deliveryConflict:boolean,observationExpired:boolean,createdAt:UTC,simulated:true}.
- Message = {id:UUID,conversationId:UUID,direction:inbound|outbound,text:string|null,type:text|unsupported,eventAt:UTC,recordedAt:UTC,attempt:Attempt|null,simulated:true}; texto null para unsupported, sin callback/BSUID/payload secreto.
- Quota = {dayUtc:YYYY-MM-DD,limit:20,used:entero 0..20,remaining:entero 0..20}; día actual del servidor y canal de conversación.

| Ruta | Entrada | Éxito |
|---|---|---|
| POST /api/channels/whatsapp/webhook | Firma/sobre §5, sin sesión | 200 {status:true,requestId} tras commit completo |
| GET /api/organizations/:org/conversations | Query {limit?:decimal entero 1..50,cursor?:base64url hasta 2 048 bytes}, default 20, sin campos extra | 200 {items:Conversation[],nextCursor:string|null,requestId} |
| GET /api/organizations/:org/conversations/:conversation/messages | Misma query, org/conversación autorizados | 200 {items:Message[],nextCursor:string|null,conversation:Conversation,quota:Quota,requestId} |
| POST /api/organizations/:org/conversations/:conversation/messages | Estricto {idempotencyKey:UUID,text:string}, límites §7 | 201 nuevo conocido; 200 repetición conocida; 202 incierto: {message:Message,attempt:Attempt,quota:Quota,warningCode:SEND_RESULT_UNKNOWN|null,requestId} |

En 202 warningCode=SEND_RESULT_UNKNOWN; 200/201 null. Un éxito acredita registro, no entrega. Primer rechazo definitivo del transporte responde 409 SEND_REJECTED con attemptId confirmado; repetir misma clave responde 200 con el mismo Attempt rejected/failed, sin invocación nueva ni afirmación de envío exitoso. 131047/131056 conservan su código específico al primer rechazo; la repetición conocida también devuelve 200 con intento/estado persistidos. Rechazos de admisión sin crear intento mantienen su error al repetirse, no se convierten en éxito. No confirmar registro → 503 RESULT_NOT_CONFIRMED, conservar clave. Escenarios de fallo solo desde arnés, no flags de usuario.

Idempotencia (org,actor,key): conflicto decidido exclusivamente por la tupla canónica (versión de contrato v1.3,conversationId,texto exacto). Persistir hash y tupla verificable; reutilizar clave con otra versión/conversación/texto →409 IDEMPOTENCY_CONFLICT. Canal, epoch y BSUID son atributos inmutables del intento original, no nuevos componentes de comparación de una repetición. Consultar intento antes de nueva admisión y no sustituir su destino por alias/configuración actuales; repetir no envía ni consume y no vuelve a exigir ventana abierta. Siempre revalidar sesión, membresía y acceso a conversación antes de mostrarlo. Doble clic concurrente: un solo ganador de base y mismo attempt.id; el perdedor consulta el resultado persistido, sin invocar transporte.

Paginación C: conversaciones por created_at DESC,id DESC (creación, no actividad); mensajes por recorded_at DESC,id DESC (recepción, no hora afirmada por emisor), fechas inmutables con precisión completa. El orden de bandeja puede ocultar conversaciones antiguas activas: limitación de laboratorio, revisar orden/índices por actividad antes del piloto, sin cambiar el cursor silenciosamente. Cursor base64url firmado HMAC con clave sintética distinta de webhook: {v:1,org,actor,recurso,conversation|null,limit,after:[timestamp,id],upperSequence,expiresAt}.

Publicación propuesta: contador transaccional por organización, no nextval/sequence independiente. Como fase final de la escritura, UPDATE contador RETURNING reserva un intervalo para las nuevas filas publicables; una sentencia de publicación asigna ese intervalo y confirma contador/filas en el mismo commit. Sin I/O externo ni más trabajo comercial después de esa fase. Si rollback, contador e intervalo también revierten. Entre escritores se serializa solo la publicación final; todo escritor, incluso el arnés, usa este protocolo. Resolver primero el conjunto completo de organizaciones; adquirir sus bloqueos de negocio y luego sus contadores en orden UUID ascendente, con orden fijo de recursos/filas dentro de cada organización que detallará SQL de LF-037. No alternar nuevamente a bloqueos de negocio tras tomar contadores. No prometer ausencia de deadlocks por ordenar únicamente el contador.

Primera página lee contador confirmado y filas filtradas por él en una sola sentencia/snapshot MVCC, SIN FOR UPDATE, FOR SHARE ni bloqueo explícito de publicación: una escritura pendiente no bloquea esa lectura. upperSequence es ese valor confirmado; páginas siguientes filtran sequence<=upperSequence y keyset estricto. Nuevos mensajes aparecen al refrescar; estados pueden actualizarse, no se promete snapshot histórico. Expira a los 15 minutos de reloj de base sin renovar al avanzar; alterado/ajeno/vencido →422 INVALID_CURSOR. Revalidar sesión aunque cursor válido. Probar lectura mientras escritor retiene publicación, rollback y dos sobres multi-organización en órdenes de entrada opuestos; inspeccionar también esperas reales, no solo contenido.

| HTTP | Códigos |
|---|---|
| Webhook | Los definidos en §5; sesión no sustituye firma |
| 401 | UNAUTHENTICATED |
| 404 | NOT_FOUND para inaccesible/ajeno/ID inválido o laboratorio deshabilitado |
| 409 | IDEMPOTENCY_CONFLICT, CHANNEL_NOT_READY, RECONNECT_REQUIRED, IDENTITY_NOT_READY, OUTCOME_REVIEW_REQUIRED, MESSAGING_WINDOW_CLOSED, SEND_REJECTED |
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
| C02 | Firma/UTF-8/JSON/tamaño/profundidad; lote válido de 1 001 actualizaciones menor a 3 MB | Rechazo total C sin efectos/log sensible; medir límite y registrar riesgo no aceptado para producción |
| C03 | Varios entry/changes/org y fallo al final | Commit completo una vez o rollback 503 |
| C04 | Duplicados concurrentes/variantes de estado | Un mensaje/proyección con historia íntegra |
| C05 | Desconocido con firma válida/cuarentena llena | 200 metadatos acotados, cero canal/contenido nuevo |
| C06 | sent→failed, read adelantado, failed tras entrega; failed sin metadata/callback | Historia/precedencia; resolver cuenta+wamid conocido sin inventar campos |
| C07 | HTTP perdido, webhook antes del acuse; failed sin metadata/callback ni wamid conocido | Huérfano en cuenta verificada, no cuarentena desconocida; acuse posterior lo correlaciona; si nunca llega, unknown persiste sin segundo envío |
| C08 | Siete días sin prueba, evento tardío/callback contradictorio | Sin fracaso/refund inventados; correlación o cuarentena |
| C09 | BSUID sin teléfono, ambos cambios de identidad/alias en conflicto | Identidad conservada o bloqueo, no fusión de prospectos |
| C10 | parent_user_id y otro portafolio; payload BSUID | Sin unión cruzada, recipient y sin to |
| C11 | PARTNER_REMOVED/error token compiten con inicio; revocación entre resolución del receptor y sus bloqueos | Revalidar asociación/estado/epoch tras bloquear; sin efectos sobre asociación obsoleta ni reactivación, conservando evidencia histórica de intentos anteriores |
| C12 | Mensaje atrasado/futuro, ventana vence tras bloqueos, 131047 | Ventana por evento y sin inicio local no autorizado |
| C13 | 4096/4097 puntos, 4096 emojis como escapes JSON, NUL/sustitutos y cuerpo sin longitud | Límites de texto y 65 536 bytes separados; no asumir unidad externa validada |
| C14 | Claves simultáneas/reutilizadas, cambio alias/epoch/membresía y rechazo repetido | Comparación solo versión/conversación/texto, destino original fijo; 409 inicial y 200 repetición de rechazo confirmado, sin nuevo envío |
| C15 | Cambio día, cuota concurrente, devolución perdida, 131056 | Límites atómicos, consumo incierto conservado, sin retry |
| C16 | Publicación retenida/rollback; dos sobres multi-org en orden opuesto; cursor alterado | GET ve contador confirmado sin esperar bloqueo de publicación; conjunto íntegro, orden fijo de bloqueos y sin omisión/duplicado |
| C17 | Lecturas antiguas, cambio org/conversación/día, doble clic | Sin sobrescritura ni destinatario equivocado |
| C18 | Móvil/teclado/axe y error de confirmación | Foco/borrador/clave preservados; simulación visible |
| C19 | Mismo build + next start: flag deshabilitado/habilitado, modo ausente/incorrecto, APP_ORIGIN externo, Host falsificado y bind no loopback | Configuración local válida funciona también con NODE_ENV production; deshabilitado 404 sin claves; inseguro falla al arrancar; cabeceras no habilitan laboratorio |
| C20 | Tipo no soportado/eco de app | Unsupported, sin ejecutar/descargar/fingir sincronización |
| C21 | Unknown persistido y persistencia no confirmada; conversación afectada y otra; revisión por arnés | Persistido libera vuelo sin devolver cuota y bloquea conversación; no confirmado puede bloquear todo el canal hasta reconciliar, jamás liberar por timeout ni reenviar clave original |
| C22 | Evento futuro y reprocesamiento desde arnés antes/después de admisibilidad | Sin procesamiento automático ni actualización prematura, auditoría sin contenido |

PostgreSQL descartable con roles separados y navegador contra servidor real; transporte local instrumentado. Inyectar pérdida/orden de respuestas sin sustituir autorización/persistencia. Medir memoria/latencia/contención del sobre límite para D-005. Estos casos no prueban custodia efectiva, permisos Meta, red productiva, factura, entrega ni cancelación externa.

## 11. Secuencia y evidencia

A. PR #32/actualización local ya completados; no conectan WhatsApp.

B. Revisar el delta v1.3 de LF-036 y decidir solo integración documental. No autoaprobar esta corrección.

C. Tras §1–2, reservar LF-037 con rutas propias, proponer SQL/permisos antes del código y autorizar laboratorio; implementar solo §3 en DRAFT y confirmar CI del SHA final. Mencionar LF-037 no crea reserva.

D. Otra propuesta de alta/adaptador/custodia/desconexión, modo y versión explícitos; después resolver §9 y autorización acotada para probar recepción/respuesta humana real. Autoservicio de terceros requiere validación adicional.

Comprobaciones ejecutadas en [spec LF-036](../specs/LF-036.md) y PR ligadas al candidato. Solo cuatro documentos; PRODUCT/PRD/DECISIONS/BACKLOG sin edición. Ningún C01–C22, migración o API Meta ejecutados: se consultó documentación pública. La propuesta corregida no concede permiso de implementación ni merge.
