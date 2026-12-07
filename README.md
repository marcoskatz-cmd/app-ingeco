# App INGECO

Punto de entrada único en el celular: login con la cuenta de Google de INGECO, módulos por permiso, bandeja de avisos con push, bot de ayuda con Claude que conoce los módulos que cada persona tiene autorizados.

Diseño técnico completo en `docs/diseno-v1.md`.

```
app-ingeco/
  backend/      Apps Script (clasp): Code.js (router), auth.js, permisos.js, avisos.js, ayuda.js, admin.js, sheets.js
  shell/        PWA estática: index.html, app.js, styles.css, sw.js, manifest.json, íconos
  push-relay/   Función Vercel con web-push (Apps Script no puede firmar VAPID ni cifrar el payload)
  docs/         diseño, integración de módulos, plantillas WhatsApp
```

## Puesta en marcha (una vez)

### 1. Backend

```bash
cd backend
clasp create --type webapp --title "APP INGECO backend"   # o pegar el scriptId existente en .clasp.json
clasp push
```

En el editor de Apps Script (o con `clasp run`):

1. Correr `setup()` → crea la planilla `APP_INGECO`, las 8 hojas, los módulos iniciales, los instructivos semilla y el primer ADMIN. **Editá EMAIL/NOMBRE/CELULAR en `setup()` antes.**
2. Completar `configurarSecretos()` y correrlo una vez (después borrar los valores del código). Propiedades:

| Propiedad | Para qué |
|---|---|
| `SPREADSHEET_ID` | la pone `setup()` |
| `GOOGLE_CLIENT_ID` | OAuth client id (Web) de Google Cloud, el mismo que en `shell/app.js` |
| `GOOGLE_HD` | dominio(s) permitidos, coma-separados. Default `grupoingeco.com.ar` |
| `CLAUDE_API_KEY` | bot de ayuda |
| `PUSH_RELAY_URL`, `PUSH_RELAY_SECRET`, `VAPID_PUBLIC_KEY` | Web Push vía relay |
| `WA_TOKEN`, `WA_PHONE_ID` | WhatsApp Cloud API (solo avisos críticos) |
| `CLAVE_<MODULO>` | secreto por módulo para `notificar` (ej. `CLAVE_INGECOV`) |
| `SHELL_URL` | link que va en el WhatsApp de alta |
| `ADMIN_NOMBRE`, `ADMIN_CELULAR` | a quién manda el bot cuando no sabe |

3. Correr `instalarTriggers()` → resumen diario 7:30 y limpieza de sesiones 3:00.
4. Desplegar: `clasp deploy -d prod` la primera vez; después siempre `clasp push && clasp deploy -i <deploymentId>` para no cambiar la URL.

Para `dev`: segundo deployment apuntando a otra planilla (`APP_INGECO_DEV`) cambiando `SPREADSHEET_ID`... como Apps Script comparte PropertiesService entre deployments, lo más simple es un **segundo proyecto** clonado con su propio `.clasp.json` (carpeta `backend-dev/` ignorada por git o un branch).

### 2. Push relay (Vercel)

```bash
cd push-relay
npx web-push generate-vapid-keys        # guardar ambas claves
vercel --prod
```

Variables de entorno en Vercel: `RELAY_SECRET` (inventalo, largo), `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:marcoskatz@grupoingeco.com.ar`. Las mismas `VAPID_PUBLIC_KEY`, `PUSH_RELAY_URL` (`https://<proyecto>.vercel.app/api/push`) y `PUSH_RELAY_SECRET` van al PropertiesService del backend.

Prueba: con tu celular suscripto, correr `probarPush()` en el editor.

### 3. Google Sign-In (una vez)

1. Google Cloud Console (con la cuenta de Workspace de INGECO) → APIs y servicios → Pantalla de consentimiento OAuth: tipo **Interno** (solo cuentas del Workspace), nombre "INGECO".
2. Credenciales → Crear credencial → **ID de cliente OAuth** → tipo *Aplicación web*. En *Orígenes autorizados de JavaScript* poner la URL del shell (ej. `https://marcoskatz-cmd.github.io`) y `http://localhost:8765` para probar. No hace falta redirect URI (se usa modo popup).
3. Copiar el client id en `CONFIG.GOOGLE_CLIENT_ID` de `shell/app.js` y en la propiedad `GOOGLE_CLIENT_ID` del backend.

### 4. Shell

1. En `shell/app.js` pegar la URL `/exec` del deployment en `CONFIG.BACKEND_URL`.
2. El shell se publica en GitHub Pages desde la rama `gh-pages`, que es `shell/` recortada con `git subtree`. Cada vez que cambie algo del shell, después del push a `main`:

```bash
git subtree split --prefix shell -b gh-pages && git push -f origin gh-pages && git branch -D gh-pages
```

   URL: https://marcoskatz-cmd.github.io/app-ingeco/ (tarda ~1 min en reflejarse). HTTPS es obligatorio para service worker y push.
3. Abrir en el celular, "Iniciar sesión con Google" con la cuenta de INGECO, aceptar avisos.

## Operación diaria

- **Alta**: Admin → Personas → "+ Nueva persona" (nombre + email de INGECO + módulos) → botón "Enviar acceso por WhatsApp". Alternativa sin alta: la persona entra con su cuenta de Google, queda creada sin módulos y el admin recibe un aviso para tildarle permisos.
- **Permisos**: la grilla persona × módulo. Cada tilde escribe/borra una fila en PERMISOS. ADMIN es un módulo más.
- **Módulo nuevo**: Admin → Módulos → "+ Nuevo módulo" (o una fila en MODULOS). Aparece en el inicio sin redeploy.
- **Instructivos**: Admin → Instructivos. El bot los lee en cada llamada; un cambio rige al instante.
- **Bot**: Admin → Bot muestra consultas, tokens y las respuestas con pulgar abajo (qué instructivo mejorar / qué pantalla rediseñar).
- **Aviso manual**: Admin → Enviar aviso (a todos, un sector, quienes tienen un módulo, o personas puntuales).

## Módulo "Enviar avisos" (v1.1)

- **Roles** (ficha de la persona en Admin → "Rol para enviar avisos"): EMISOR (sus áreas), EMISOR_GLOBAL (toda la empresa), APROBADOR. ADMIN cuenta como aprobador.
- **Flujo**: redactar → pendiente → aprobar/rechazar → (programado) → enviado. Quien es aprobador envía directo.
- **Destinatarios**: toda la empresa, áreas, obras o personas puntuales, con conteo en vivo. Una persona puede estar en varias áreas y en una obra.
- **Lecturas**: por aviso, listas de quién leyó (con hora) y quién no, y botón "Reenviar a los que no leyeron" (push nuevo, sin filas nuevas).
- **Adjuntos**: hasta 8 MB, van a la carpeta de Drive "APP INGECO - Adjuntos de avisos", compartidos solo con el dominio.
- **Programación**: fecha y hora; un trigger cada 5 min los despacha.
- **Personas sin cuenta**: Admin → "+ Sin cuenta" crea un link personal `#ver/<token>` (se manda por WhatsApp). Solo ven su bandeja y reciben push. Se puede regenerar o revocar desde la ficha.
- **Áreas y obras**: pestaña "Áreas y obras" en Admin. Obras: pegar del maestro una por línea.
- **Historial**: el 1 de enero se archiva el año anterior en una planilla "APP_INGECO archivo <año>" y se avisa al admin. "Exportar año" genera una copia sin borrar.
- **Migración desde v1.0**: correr `migrarV2()` (idempotente). Ya corrida en producción el 6-oct-2026.

## Qué sabe el bot

- Cómo usar los módulos **que esa persona tiene autorizados**, con los INSTRUCTIVOS, priorizando el módulo desde el que abrió la ayuda.
- Qué módulos tiene, para qué sirve cada uno, con qué rol, y quién es el responsable.
- Si pregunta por un módulo que existe pero no tiene: le dice para qué sirve en una frase y que pida acceso a Marcos. No explica su uso.
- Datos en vivo ("cuánto stock hay"): deriva al módulo o al botón de WhatsApp. Nunca inventa.
- Fusible: 30 consultas por persona por día.

## Acceso a los sistemas (tickets y guard.js)

Al tocar una tarjeta, la app pide un ticket de un solo uso (5 min) y abre el sistema con `?tk=…`. El sistema lo canjea
una vez; un link copiado no sirve por fuera. Los sistemas estáticos solo necesitan `guard.js` en el `<head>`
(ver `docs/integracion-modulos.md`). Pedidos de compra y Ropa canjean el ticket en su propio backend.

## Contratos para los módulos

Ver `docs/integracion-modulos.md`. Resumen:

```
POST <exec> {"accion":"validar_token","token":"…","modulo":"INGECOV"}
  → {ok, legajo, nombre_visible, email, sector, rol_en_modulo, modulos:[…]}

POST <exec> {"accion":"notificar","clave_sistema":"…","modulo":"INGECOV","destinatarios":["12", {"rol":"TALLER"}, {"sector":"Taller"}],
             "tipo":"vencimiento_doc","titulo":"…","cuerpo":"…","url_destino":"https://…","prioridad":"normal|critica"}
  → {ok, avisos:[{legajo, id, canales}]}
```

## Desde el 7-dic-2026: el backend corre sobre la plataforma nueva

El shell y `guard.js` llaman a `https://ingeco-plataforma.vercel.app/api/app` (repo `ingeco-plataforma`, carpeta
`sistemas/app`). El proyecto de Apps Script quedó con dos archivos: `backend/Code.js` (**reenvío**: la dirección
vieja `/exec` le pasa todo a la plataforma, así los sistemas que no se migraron y los celulares con la app vieja
guardada siguen andando) y `backend/satelite.js` (la copia de la plataforma hacia las planillas de Google).

- **No volver a subir el backend viejo con clasp.** Está en `backend/anterior/` (versión 61).
- Los cambios de lógica del backend se hacen en `ingeco-plataforma/sistemas/app/`.
- La planilla APP_INGECO se copia sola cada 5 minutos; USUARIOS, MODULOS, PERMISOS, AREAS, OBRAS e INSTRUCTIVOS
  se pueden seguir editando a mano.
- Las tareas (resumen diario, limpieza de sesiones, avisos programados, archivo anual) corren en la plataforma;
  los disparadores viejos de este proyecto llaman a funciones vacías.
- El shell se publica igual que antes: `git subtree push --prefix shell origin gh-pages`.
- Volver atrás: `clasp deploy -i AKfycbx9NN1FfOQjUjfymLXrMyd2QM6l96HP0lxY6RC7_xKsbDlO0PnwdHbaMtag54VYFor0 -V 61`,
  volver a subir el backend de `backend/anterior/` y reponer la URL en `shell/app.js` y `shell/guard.js`.
