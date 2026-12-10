# LeadFlow — propuesta de canales: primer piloto WhatsApp

Fecha: 2026-12-10, America/Lima. Versión 1.0 propuesta para revisión.

## Estado y autorización

Versión 1.0 propuesta, LF-036. Responsable ChatGPT; revisión independiente Claude pendiente. Esta entrega solo documenta el piloto. No existe implementación ni autorización de conexión, envío, aceptación de términos, contratación, facturación, gasto o producción. Presupuesto actual: USD 0 / S/ 0.

Base: merge de PR #32, ed96774d0408b21b4358d5fae36c9c4be1eeaac1. LF-035 quedó integrado con head 915b37cdf2ec4e6e420a345acbcd48fb3059b56b; sus padres y árbol se comprobaron con Git. Su reserva se reconcilia en HANDOFF sin cambiar de responsable histórico. LF-036 reserva solo cuatro documentos, según su [especificación](../specs/LF-036.md).

AGENTS.md exige propuesta versionada, revisión independiente y aprobación antes de implementar cambios de esquema, permisos y contratos API. PRODUCT.md excluye actualmente conectores de envío; DECISIONS.md D-008 difiere monetización. Esta propuesta presenta una ampliación futura explícita de producto; todavía no cambia esos documentos ni abre facturación. Las rutas y entidades de este documento son candidatas: requieren contrato implementable revisado antes de cualquier migración o endpoint.

## Resultado comercial buscado

Una empresa inicia sesión en LeadFlow, el propietario conecta su WhatsApp empresarial mediante autorización oficial y su equipo recibe y responde consultas dentro del CRM. Cada empresa conserva sus activos y paga su consumo de WhatsApp directamente a Meta. LeadFlow no crea ni modifica campañas publicitarias.

Recorrido futuro del piloto: consulta entrante → conversación → vinculación o creación confirmada de prospecto → respuesta escrita y enviada por una persona → seguimiento → avance de etapa → indicadores existentes.

## Límites del primer incremento

- WhatsApp Cloud API oficial; conexión empresarial y texto uno a uno.
- Una organización piloto del propietario y un número empresarial, seleccionados posteriormente. Cero cuentas reales utilizadas ahora.
- Botón de conexión oficial, estado y desconexión; bandeja y ficha vinculada.
- Recepción de texto, lectura paginada y respuesta manual dentro de la ventana permitida por Meta.
- Identificador de mensaje y estados verificables; errores, permisos, caducidad, revocación y respuesta perdida visibles.
- Pruebas offline y laboratorio con transporte local antes de cualquier prueba externa.

Fuera: campañas, presupuestos publicitarios, anuncios, audiencias, envíos masivos, plantillas de marketing, mensajes programados, IA que envía, llamadas, grupos, medios/descargas, WhatsApp personal, automatización de WhatsApp Web, Messenger, Instagram, TikTok, cobros recurrentes, billetera o pasarela. La coexistencia con WhatsApp Business móvil se evalúa aparte; no prometer importación del historial previo ni conservación automática de todas las funciones.

El asistente actual sigue independiente: generar/copy de borrador no debe invocar un envío. No habilitar Gemini ni AUTOPILOT. BACKLOG sigue byte-idéntico con `execution_enabled=false`.

## Experiencia propuesta

1. Configuración → Canales, en la organización seleccionada: cuenta, rol, proveedor, número enmascarado, conexión y responsable.
2. El propietario abre el flujo oficial de Meta. La identificación y el código de verificación se completan en Meta; LeadFlow no pide la contraseña social. Una solicitud de conexión está ligada a usuario, organización, sesión, nonce y vencimiento de un solo uso.
3. El servidor verifica el resultado y los activos concedidos antes de fijar la asociación. Si no puede comprobarlo, no muestra «Conectado».
4. Una sección de pagos explica «Consumo de WhatsApp facturado por Meta a tu empresa» y enlaza al administrador oficial. No captura tarjetas ni acepta cargos en nombre del cliente.
5. Bandeja con organización siempre visible, lista de conversaciones, filtro y paginación; panel de conversación y ficha del prospecto. Carga, error y vacío diferenciados. Sin confundir «recibido», «aceptado por el proveedor», «entregado» y «leído».
6. Contacto sin prospecto: ofrecer vincular uno existente o crear con confirmación. Coincidir solo en el nombre nunca fusiona ni identifica. Datos opcionales ausentes no se inventan.
7. El envío muestra destinatario, canal y texto antes de pulsar Enviar. La acción es humana; si la ventana está cerrada se bloquea en servidor y se explica. No convertir una respuesta libre en plantilla silenciosamente.
8. La desconexión detiene nuevos envíos localmente y explica qué permisos externos siguen pendientes de revocar. No declara revocación remota sin confirmación.

## Permisos propuestos para revisión

| Acción | Propietario | Administrador | Vendedor |
|---|---|---|---|
| Conectar, sustituir número, desconectar | Sí | No inicialmente | No |
| Configuración financiera externa | Solo por el titular autorizado en Meta | No desde LeadFlow | No |
| Leer y responder dentro de la organización | Sí | Sí | Sí, como gestión comercial actual |
| Consultar metadatos operativos | Sí | Sí, sin secretos | Estado necesario para trabajar |
| Ver credenciales o tokens | Nunca en interfaz | Nunca | Nunca |

Esta matriz conserva el acceso comercial compartido vigente dentro de cada organización. No introduce aislamiento por vendedor sin especificarlo y revisarlo. Toda petición revalida sesión, membresía, rol, estado de canal y organización; ocultar botones no autoriza ni deniega por sí solo.

## Modelo de datos candidato, no migración

Entidades candidatas: `channel_connections`, `channel_onboarding_attempts`, `channel_contacts`, `conversations`, `messages`, `message_status_events`, `inbound_events`, `outbound_attempts` y auditoría mínima. Reutilizar componentes transaccionales existentes solo cuando sus contratos encajen; no reutilizar contabilidad simulada de AUTOPILOT como garantía operacional.

- Toda relación comercial contiene `organization_id`, RLS y claves foráneas compuestas donde corresponda. Rol runtime sin privilegios de provisionador.
- Asociación única del identificador de canal/número externo a una organización en este primer piloto. Rechazar compartirlo entre organizaciones hasta definirlo expresamente.
- Resolver la organización desde una asociación externa verificada en servidor, nunca desde un `organization_id` recibido del webhook o navegador.
- Identidad de interlocutor por identificador externo con su ámbito de canal/empresa. No exigir teléfono: Meta documenta usuarios con BSUID cuyo número puede omitirse. El cambio de identidad o cuenta requiere política explícita, no fusión por nombre.
- No modificar ni eliminar interacciones aportadas manualmente. Una conversación externa vinculada conserva su procedencia y los identificadores de origen.
- Tokens cifrados del lado servidor mediante mecanismo de custodia aún no seleccionado, separado de las tablas comerciales y fuera de logs. No guardar secretos operativos en este borrador ni elegir claves maestras aquí.
- Definir por separado retención de mensajes, datos de recepción y auditoría. No aplicar automáticamente las 24 horas del staging de importaciones a conversaciones comerciales.

## Contratos HTTP candidatos

Rutas ilustrativas, pendientes de contrato versionado completo; ninguna instalada:

- `GET /api/organizations/:org/channels`: metadatos, capacidades y estado; sin secretos.
- `POST /api/organizations/:org/channels/whatsapp/onboarding`: crea intento acotado de conexión para propietario, sin conceder autorización por el navegador.
- `POST /api/organizations/:org/channels/whatsapp/complete`: consume código/nonce de un solo uso y valida activos desde servidor.
- `POST /api/organizations/:org/channels/:channel/disconnect`: bloqueo local durable y resultado remoto distinguido, con idempotencia.
- `GET /api/organizations/:org/conversations`: cursor estable y límites.
- `GET /api/organizations/:org/conversations/:conversation/messages`: lectura aislada y paginada.
- `POST /api/organizations/:org/conversations/:conversation/messages`: envío manual; clave idempotente y hash del destinatario, conexión, texto y versión de contrato.
- Endpoint público de verificación/recepción de Meta: contrato separado del API autenticado; firma sobre bytes originales, límites de tamaño y asociación de canal verificada. El desafío de alta por sí solo no autentica las notificaciones.

Errores propuestos: `CHANNEL_NOT_READY`, `RECONNECT_REQUIRED`, `MESSAGING_WINDOW_CLOSED`, `LOCAL_QUOTA_EXCEEDED`, `SEND_REJECTED`, `SEND_RESULT_UNKNOWN`, `IDEMPOTENCY_CONFLICT`. IDs ajenos no revelan existencia. Respuestas sin tokens, contenido sensible ni errores crudos del proveedor.

## Recepción y estados de entrega

1. Verificar firma sobre cuerpo original, tamaño, estructura y canal antes de procesar. Se necesitan pruebas de firmas incorrectas, JSON mal formado y canal ajeno.
2. Registrar el evento recibido de forma durable antes del acuse de aceptación. Si no puede persistirse, responder fallo recuperable; no confirmar y perder el evento silenciosamente.
3. Deduplicar con identificadores y tipos de evento; permitir distintos estados para el mismo mensaje. El reintento no crea conversaciones, mensajes ni prospectos duplicados.
4. Diseñar procesamiento recuperable con la base existente; cola durable/worker y forma de ejecución siguen pendientes de decisión operativa. No crear infraestructura ni workflows de ejecución en esta etapa.
5. Conservar evidencia suficiente para eventos repetidos, atrasados y reordenados. No sustituir `read` por `sent` ante un evento antiguo ni inventar entrega porque el HTTP de envío respondió bien.
6. Tipos de mensaje fuera del piloto se muestran como no compatibles y no se descargan automáticamente. No fingir que no llegaron.

## Envío y resultados inciertos

Estados candidatos: `queued → attempting → provider_accepted → delivered → read`, o rechazo confirmado; un resultado de transporte incierto es `unknown`.

La acción humana se guarda con identidad, destinatario, conexión, hash y clave antes del envío. Misma clave y mismo contenido devuelve el intento existente; misma clave con contenido distinto responde conflicto. Un registro durable impide que dos trabajadores autoricen el mismo intento. Antes del envío revalidar permisos, conexión y ventana; documentar el comportamiento si la revocación compite con el inicio.

Si se pierde la respuesta después de que pudo salir la petición, NO reenviar automáticamente. No prometer exactly-once al proveedor ni restaurar cuotas sin evidencia. Conservar reserva y evidencia, buscar estados correlacionables y permitir reconciliación explícita. Si el proveedor no ofrece correlación suficiente, la interfaz mantiene el estado incierto; no inventa un estado final.

Un fallo confirmado antes de cualquier envío permite devolver la reserva solo si la base confirma esa devolución. Un acuse de Meta solo demuestra aceptación; la entrega requiere evidencia posterior.

## Consumo, costes y renovaciones

- Propuesta: cliente titular de sus activos y medio de pago en Meta; LeadFlow no comparte línea de crédito ni adelanta su saldo.
- Los costes de operar LeadFlow siguen a cargo del proveedor de LeadFlow y se cubrirán con su modelo comercial futuro.
- No hay precio ni pasarela aprobados. Suscripción de LeadFlow, consumo de WhatsApp y presupuesto publicitario son tres conceptos separados. D-008 necesita una decisión nueva antes de implementar cobros.
- No codificar tarifas en frontend. Las cifras estimadas se identifican como estimaciones con fecha/mercado/categoría; la factura de Meta no se sustituye por un contador local.
- Una cuota local limita uso en LeadFlow, pero no garantiza el gasto total de la cuenta externa, que podría utilizar otros canales o herramientas.
- Para el primer envío real deben aprobarse cantidad máxima, destinatarios de prueba, horario y presupuesto. Hoy el presupuesto autorizado para esta preparación es cero y no se hacen envíos.
- Renovación del plan y autorización del canal son independientes. Mostrar reconexión requerida por revocación/caducidad; pagar no reautoriza activos. No suspender o borrar datos por una política comercial todavía inexistente.

## Matriz mínima de aceptación futura

| Prueba | Evidencia requerida |
|---|---|
| Propietario conecta; admin/sales intentan conectar | Denegación real en servidor; cero credenciales ni permisos nuevos |
| Intento de alta reproducido o cambiado de organización | Nonce consumido una vez; no asociación cruzada |
| Canal externo ya asociado a otra organización | Rechazo sin revelar datos ajenos |
| Firma inválida y canal desconocido | Cero datos comerciales persistidos |
| Evento duplicado y diez entregas concurrentes | Un mensaje y un contacto por identidad externa |
| Eventos de estado reordenados | Historia conservada y estado mostrado no regresivo |
| Contacto sin teléfono y con BSUID | Recepción válida sin inventar teléfono ni fusionar por nombre |
| Envío concurrente con la misma clave | Un intento autorizado, resultado reutilizable |
| Respuesta perdida tras envío y reinicio | Estado incierto; ningún reenvío automático |
| Permiso revocado, desconexión y ventana vencida | Sin nuevos envíos tras el punto de corte definido; estado claro |
| Organizaciones A/B | Sin lectura, asociación o envío cruzado |
| Base no disponible al recibir | Sin acuse falso de persistencia |
| Texto hostil y campos grandes | XSS neutralizado, límites y logs sin contenido sensible |
| Lecturas antiguas, cambio de organización y doble clic | Sin sobrescritura ni destinatario incorrecto |
| Escritorio, móvil y teclado | Cuenta/organización visibles, foco y borradores preservados |
| Transporte simulado | Cero red, cero gasto y etiqueta de simulación visible |
| Piloto real autorizado | Eventos reales medidos, consumo consultado en Meta y protocolo de cierre |

La tabla es un plan, no pruebas ejecutadas. Los mocks no demuestran aprobaciones de Meta, custodia real, entrega, exactitud de factura ni comportamiento de red real.

## Secuencia de trabajo y puertas

A. PR #32 ya está integrado y revisado; la instalación local del propietario se actualizó al mismo merge con respaldo previo, datos íntegros y sin migraciones. Este resultado no conecta WhatsApp.

B. LF-036 registra la reserva y esta propuesta documental antes de cualquier código. Revisar independientemente la propuesta y resolver el alcance y los contratos API, permisos y esquema detallados; documentar en PRODUCT/PRD/DECISIONS los cambios aprobados antes de implementar. No inferir aprobación técnica ni operativa a partir de aceptar la idea comercial.

C. Implementar un primer PR DRAFT de contratos, persistencia, recepción y bandeja con transporte offline. Ejecutar migraciones solo en laboratorio expresamente autorizado; ninguna dependencia nueva sin aprobación. Pruebas de PostgreSQL y navegador; confirmar CI en SHA exacto.

D. Implementar el flujo de alta oficial y adaptador deshabilitado en PR separado revisable, tras aprobar la custodia de secretos y el contrato. No introducir una conexión operativa por el simple hecho de integrar código.

E. Preparar acceso oficial de Meta y piloto de un negocio: titular y número, revisión de app/permisos y verificación aplicables, dominio HTTPS y callback, política de privacidad/retención, medio de pago del cliente, presupuesto y datos de prueba. Cada aceptación y autorización real corresponde al titular.

F. Con autorización concreta, probar recepción y respuesta manual real con destinatarios acordados, comprobar factura/consumo y cerrar incidencias. No abrir autoservicio público sin esta evidencia.

Después: captación de Meta Lead Ads, Messenger/Instagram y TikTok en contratos independientes. Sin creación de campañas ni envíos automáticos de IA.

## Fuentes oficiales consultadas el 2026-12-10

- [Meta: Embedded Signup](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview): flujo oficial, propiedad del cliente, pagos según tipo de proveedor y aprobaciones. Usar versión vigente; no comenzar con v2/v3 retiradas.
- [Meta: onboarding como Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider): pasos del servidor y medio de pago del cliente.
- [Meta: precios](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing): cobro por entrega, mercado/categoría y condiciones vigentes. No usar la antigua premisa de respuestas de servicio ilimitadas gratis.
- [Meta: webhooks](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview): recepción de mensajes/estados e identidad BSUID con teléfono opcional.

## Evidencia y siguientes autorizaciones

Se leyeron AGENTS, PRODUCT, PRD, DECISIONS, AUTOPILOT y BACKLOG; se verificó el merge real de PR #32 y se registró LF-036 antes de redactar este contrato. Las comprobaciones documentales y de coordinación ejecutadas se enumeran en la [spec LF-036](../specs/LF-036.md); CI se reporta ligado al candidato del PR. La matriz de aceptación anterior es futura: ninguna prueba de WhatsApp fue ejecutada.

Solo cambian HANDOFF, ROADMAP, spec LF-036 y este contrato. Sin código, dependencias, migraciones, workflows, configuración o credenciales, ni cambios a PRODUCT/PRD/DECISIONS/BACKLOG. La base y la aplicación local del propietario no forman parte de esta rama documental.

Puertas pendientes antes de operación real: revisión y aprobación del alcance/contratos; custodia de secretos y retención; aplicación y permisos oficiales de Meta; titular/número y requisitos de coexistencia; transporte/callback y ejecución recuperable; destinatarios, cuotas y presupuesto concretos; evidencia de pruebas externas autorizadas. No se dan por resueltas mediante mocks ni por integrar documentación.
