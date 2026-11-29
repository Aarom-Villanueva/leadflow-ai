# Invitaciones y verificación de correo en laboratorio local — LF-031

Incremento para **laboratorio local**. No hay proveedor de correo, correo real ni decisión de producción (D-003 sigue pendiente). Contrato completo en docs/specs/LF-031.md.

## Qué permite

- Owner y admin invitan a una dirección con rol `admin` o `sales` (nunca `owner`) desde «Administración → Invitaciones», listan las invitaciones de su organización y las revocan.
- La persona invitada abre el enlace, inicia sesión con la cuenta de esa dirección, **verifica su correo** si hace falta y acepta de forma explícita. La invitación no crea ni cambia membresías antes de aceptarse, no sobrescribe roles existentes ni restaura miembros revocados (esos casos devuelven conflicto: un administrador debe restaurar al miembro).
- Caduca a los 7 días; el token es aleatorio, de un solo uso y solo se guarda su SHA-256.

## Migración local explícita (0006)

1. Requiere 0001–0005 aplicadas con sus checksums y roles provisionador/runtime separados, igual que 0005 (docs/ORGANIZATION-ADMIN-LOCAL.md).
2. **Detener y drenar la aplicación anterior antes de aplicarla.** El runner espera como máximo 5 s por bloqueo (`ORGANIZATIONS_MIGRATION_LOCK_TIMEOUT_MS`, 100–30000) y falla sin dejar cambios si una transacción antigua sigue abierta.
3. Con `IDENTITY_MIGRATION_URL` (provisionador) e `IDENTITY_RUNTIME_ROLE` configurados solo para el proceso: `node scripts/invitations/migrate.mjs`. Antes de aplicar, y también al repetir, rechaza —sin revocar nada— cualquier privilegio efectivo del runtime (propio, heredado, de PUBLIC o por columna): escritura sobre organizaciones, membresías y auditoría, y cualquier acceso (lectura incluida) al libro de recibos y a la tabla de invitaciones, **también al repetir con el mismo checksum**; comprueba dentro de la transacción que los privilegios por defecto no expongan la tabla de invitaciones.
4. Todo (tabla, funciones, grants y checksum) se confirma en una sola transacción; repetir con el mismo checksum no cambia nada. No hay rollback automático ni migración al arrancar.

## Correo local de pruebas

- Variable `LOCAL_MAIL_OUTBOX_DIR`: directorio **absoluto cuya ruta real** (enlaces simbólicos resueltos) queda fuera del directorio de trabajo real y de cualquier repositorio (cualquier ancestro con `.git`). La comprobación es por segmentos de ruta —`..revision` es un nombre, no una ruta ascendente— y se repite en cada envío; los archivos se crean con `wx`, sin seguir enlaces. Cada mensaje es un archivo JSON 0600; los enlaces llevan el token en el **fragmento** (`#token=…`), que no llega al servidor ni al Referer.
- El adaptador solo existe si `APP_ORIGIN` es `http` en `localhost`, `127.0.0.1` o `[::1]` y el directorio cumple lo anterior. Con un origen HTTPS no local, o sin la variable, el envío falla cerrado: no se entrega correo y la verificación responde «no disponible». No hay ruta HTTP que lea el buzón, no se registra su contenido y no es un proveedor. Los archivos contienen tokens en claro: es un laboratorio, nunca un entorno con datos reales.
- **Entrega de invitaciones en dos fases.** El mensaje se prepara en `staging/` (nombre = hash de organización, actor y clave + hash de la carga + hash del token, creado de forma atómica), se confirma la base y solo tras un COMMIT correcto se publica con un enlace duro atómico hacia un nombre determinista (`invitation-<clave>.<carga>.<variante>.json`); los preparados no son visibles como correo. La existencia de ese archivo es la evidencia de entrega: solo entonces la solicitud responde éxito. Ninguna llamada elimina un preparado porque ella misma haya sido rechazada (otra llamada idéntica pudo confirmar la solicitud). Un fallo del COMMIT no publica nada y repetir la misma clave reutiliza el token; un fallo de publicación tras el COMMIT responde 503 `MAIL_PENDING` y repetir publica exactamente un correo; si la invitación está confirmada pero su preparado desapareció, la respuesta es 503 `MAIL_LOST` (revocar e invitar de nuevo), nunca éxito. El barrido solo actúa sobre preparados de más de 24 h y consulta la base (`lf_invitation_delivery_state`, que recibe solo el hash): conserva toda entrega confirmada aún pendiente y elimina los ya publicados y los que no pertenecen a una invitación pendiente. Por eso pueden quedar preparados de solicitudes rechazadas hasta ese barrido.
- La verificación usa el flujo real de Better Auth (`sendVerificationEmail`/`verifyEmail`, JWT firmado de 1 h): es Better Auth quien establece `emailVerified`; la aplicación no lo escribe. El registro no envía correo y no lo exige; solo aceptar una invitación exige correo verificado.

## Operación y límites

- Laboratorio y navegador: `INVITATIONS_TEST_ADMIN_URL` (base nueva `lf031_invitations_test` en loopback), `npx --no-install vitest run --config vitest.invitations.config.ts`; navegador con `APP_ORIGIN=http://127.0.0.1:4315`, `DATABASE_URL` del runtime, `AUTH_SECRET` sintético efímero y `LOCAL_MAIL_OUTBOX_DIR`; `npx --no-install playwright test --config playwright.invitations.config.ts`.
- Política del invitador: si al aceptar el invitador ya no es owner/admin vigente, la aceptación falla con `INVITER_NOT_AUTHORIZED` sin cambiar nada.
- La página de aceptación liga la vista, la inspección y la aceptación al mismo token y generación del fragmento; un intento en vuelo o incierto conserva su clave aunque cambie el fragmento y bloquea aceptar otra invitación hasta resolverse. Un reintento de aceptación que recibe un rechazo distinto del 409 de versión sigue incierto: recargar la página (con el enlace) lo descarta.
- Límites: intentos inciertos solo en memoria del navegador; no hay reenvío (se revoca y se vuelve a invitar), ni retención o limpieza de invitaciones, ni envío real; el token de verificación de Better Auth es un JWT que puede repetirse hasta su expiración; sin pruebas de volumen ni hardening de IP/proxy.
