# OpenCode Cloudflare Plugin

Plugin global para **OpenCode V2** que añade gestión completa de **Cloudflare** desde cualquier proyecto: autenticación, cuentas, zonas, DNS, **Workers**, **Pages**, despliegues directos y acceso a la API v4.

Diseñado para funcionar en **Android ARM64 (Bionic)** sin PRoot, sin Wrangler y sin `workerd`, usando Node.js nativo y la API REST de Cloudflare.

---

## Características

- **Autenticación global** (sirve para todos los proyectos):
  - **API Token** (recomendado)
  - **Global API Key + email**
  - Respaldo por variables de entorno
- **Integración nativa con OpenCode:** Cloudflare aparece en el diálogo de conexión de integraciones y en `opencode auth list`. Puedes conectar, cambiar de credencial y desconectar desde la interfaz de OpenCode; los cambios se sincronizan automáticamente con el plugin.
- **Almacenamiento seguro:** `~/.config/opencode/cloudflare/auth.json` con permisos `0600` (carpeta `0700`), secretos siempre enmascarados en salidas.
- **CLI con entrada oculta** (`opencode-cloudflare conectar`) para pegar tokens sin que queden en el historial de la terminal ni del chat.
- **16 herramientas** para el agente (`cloudflare_*`) con Code Mode.
- **4 comandos slash**: `/cloudflare-estado`, `/cloudflare-conectar`, `/cloudflare-configurar`, `/cloudflare-desconectar`.
- **Gestión DNS:** listar zonas, listar/crear/actualizar/eliminar registros DNS.
- **Workers:** detectar entrypoint, empaquetar TypeScript/JavaScript con `esbuild`, aplicar `vars` y bindings de `wrangler.toml/jsonc`, subir el módulo y habilitar `workers.dev`.
- **Pages:** Direct Upload real por API (crea el proyecto si no existe, hashes BLAKE3, `check-missing`, `upload`, `upsert-hashes`, manifest multipart, `_headers`/`_redirects`/`_routes.json`).
- **API completa:** `cloudflare_api_request` para cualquier endpoint v4 (`{account_id}` se sustituye automáticamente).
- **Permisos:** las operaciones destructivas o de escritura piden confirmación mediante el sistema de permisos de OpenCode.
- **Regla global** (`rules/cloudflare-AGENTS.md`) que instruye al agente sobre el uso seguro de las credenciales y el flujo de despliegue.

---

## Requisitos

- **OpenCode V2** (probado en `v2.4.1`).
- **Node.js >= 20** en el `PATH` (probado en `v26`).
- **npm** solo para instalar dependencias de `tools/` (`esbuild`, `@noble/hashes`, `smol-toml`).
- Una cuenta de Cloudflare y un **API Token** (recomendado) o **Global API Key + email**.

> **Nota Android:** Wrangler y `workerd` no funcionan de forma nativa en Android ARM64. Este plugin no los usa: empaqueta Workers con `esbuild` y habla directamente con la API de Cloudflare.

---

## Instalación

### 1. Clonar e instalar

```sh
git clone https://github.com/jostyace/opencode-cloudflare.git
cd opencode-cloudflare
sh scripts/install.sh
```

El script:
1. Copia el plugin a `~/.config/opencode/plugins/cloudflare/` (descubierto automáticamente por OpenCode, sin editar `opencode.json`).
2. Copia la regla a `~/.config/opencode/rules/cloudflare-AGENTS.md`.
3. Instala las dependencias de `tools/` (incluido el binario `esbuild` para tu plataforma).
4. Instala el CLI `opencode-cloudflare` en `$PREFIX/bin/`.

Después recarga OpenCode:

```sh
opencode reload
```

### Instalación manual

```sh
npm run setup                     # instala tools/ y regenera vendor/
mkdir -p ~/.config/opencode/plugins/cloudflare ~/.config/opencode/rules
cp -R index.ts cli.mjs package.json lib vendor tools ~/.config/opencode/plugins/cloudflare/
cp rules/cloudflare-AGENTS.md ~/.config/opencode/rules/
mkdir -p ~/.config/opencode/plugins/cloudflare/tools
(cd ~/.config/opencode/plugins/cloudflare/tools && npm install --omit=dev)
cp bin/opencode-cloudflare "$PREFIX/bin/opencode-cloudflare"
chmod +x "$PREFIX/bin/opencode-cloudflare"
```

### Verificar instalación

```sh
opencode api get /api/plugin    # debe aparecer "cloudflare" activo
opencode api get /api/command   # debe listar cloudflare-estado, etc.
opencode-cloudflare version
```

---

## Conectar tu cuenta

### Desde la interfaz de OpenCode (recomendado)

El plugin registra **Cloudflare** como integración nativa de OpenCode:

1. Abre el diálogo de conexión de integraciones de OpenCode (el botón/aviso de conectar del inicio o el comando **Conectar proveedor** / **Connect provider**) y busca **Cloudflare** en el grupo **Servicios**.
2. Elige **Tipo de autenticación**: `API Token (recomendado)` o `Global API Key + email`.
3. En el paso **Abrir Cloudflare y crear el API Token**, pulsa **Abrir** (o **Open**): se abre el panel oficial de Cloudflare en la pantalla de creación de token con estos permisos ya seleccionados:
   - `Workers Scripts: Edit`
   - `Cloudflare Pages: Edit`
   - `Zone: Read`
   - `DNS: Edit`
   - `Account Settings: Read`
   El nombre del token aparece pre-rellenado como `OpenCode Cloudflare` y el ámbito es todas las cuentas/zonas (`accountId=*`, `zoneId=all`). Pulsa **Crear token** en Cloudflare, copia el token y vuelve a OpenCode. Si el navegador no se abre, la interfaz muestra el enlace completo para copiarlo.
4. Vuelve a OpenCode, pulsa **He completado** y pega la credencial en el campo de clave.
5. Si elegiste Global API Key, escribe el **Email de Cloudflare** cuando aparezca el campo (la Global API Key también se puede copiar desde esa misma página de API Tokens).
6. La credencial queda guardada en el almacén de OpenCode (visible en `opencode auth list`) y se sincroniza automáticamente con `~/.config/opencode/cloudflare/auth.json` para que las herramientas y el CLI la usen.
7. Para **desconectar**, elimina la conexión de Cloudflare desde ese mismo diálogo; el plugin borra `auth.json` automáticamente.

> **Sobre el flujo OAuth tipo Antigravity/MCP:** el servidor MCP oficial de Cloudflare (`mcp.cloudflare.com`) usa OAuth con su propio cliente y devuelve un token para ese servidor MCP. Este plugin usa la API REST v4 de Cloudflare (Workers, Pages, DNS), por lo que utiliza el flujo oficial de **API token template URL** de Cloudflare: abre la misma pantalla de concesión/creación de permisos con todo pre-seleccionado. Cloudflare no permite que un plugin local obtenga automáticamente el token recién creado sin registrar un cliente OAuth propio; por eso se copia una vez y OpenCode lo guarda de forma segura.

> La sincronización es automática al arrancar el plugin y ante eventos de credenciales (`credential.updated` / `credential.switched`). Si conectas o desconectas desde el CLI, hazlo también en la interfaz si quieres mantener ambos lados alineados.

### Desde la terminal

Ejecuta en una **terminal** (la entrada de secretos es oculta):

```sh
opencode-cloudflare conectar
```

Te preguntará:
1. Tipo de autenticación: **API Token** (recomendado) o **Global API Key + email**.
2. La credencial (no se muestra al escribirla).
3. Si hay varias cuentas, cuál usar como activa.

Las credenciales se verifican contra la API antes de guardarse globalmente en:

```
~/.config/opencode/cloudflare/auth.json   (0600)
```

### Variables de entorno (alternativa)

Si no hay archivo guardado, el plugin usa:

| Variable | Uso |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | API Token (tiene prioridad) |
| `CLOUDFLARE_EMAIL` + `CLOUDFLARE_GLOBAL_API_KEY` (o `CLOUDFLARE_API_KEY`) | Global API Key + email |
| `CLOUDFLARE_ACCOUNT_ID` | Cuenta activa (opcional) |
| `OPENCODE_CLOUDFLARE_CONFIG_DIR` | Cambia la carpeta de credenciales (opcional, útil para pruebas) |

### Permisos recomendados del API Token

Para Workers + Pages + DNS, crea un token en **Cloudflare Dashboard → My Profile → API Tokens** con:

- `Workers Scripts: Edit`
- `Cloudflare Pages: Edit`
- `Zone: Read` y `DNS: Edit` (por zona o todas las zonas)
- `Account: Read` (para listar cuentas)

---

## Comandos slash

| Comando | Descripción |
| --- | --- |
| `/cloudflare-estado` | Estado de la conexión, cuenta activa, cuentas accesibles y verificación. |
| `/cloudflare-conectar` | Flujo seguro de conexión (usa variables de entorno si existen; si no, indica cómo conectar desde la interfaz de OpenCode o en terminal). |
| `/cloudflare-configurar` | Muestra cuentas/activa e indica cómo cambiarla o reconectar. |
| `/cloudflare-desconectar` | Elimina las credenciales globales guardadas (avisa si queda una credencial activa en la interfaz de OpenCode). |

---

## Herramientas del agente (`cloudflare_*`)

| Herramienta | Descripción |
| --- | --- |
| `cloudflare_auth_status` | Estado de conexión, credenciales enmascaradas, cuenta activa y verificación. |
| `cloudflare_auth_connect` | Verifica y guarda credenciales globales (prefiere interfaz de OpenCode, CLI o variables de entorno). |
| `cloudflare_account_select` | Selecciona la cuenta activa por ID o nombre. |
| `cloudflare_auth_disconnect` | Borra las credenciales guardadas (pide permiso). |
| `cloudflare_project_detect` | Detecta si un proyecto es Worker o Pages, nombre, entrypoint, salida y `wrangler.*`. |
| `cloudflare_zones_list` | Lista zonas/dominios accesibles. |
| `cloudflare_dns_list` | Lista registros DNS de una zona (por nombre de dominio o ID). |
| `cloudflare_dns_create` | Crea un registro DNS (pide permiso). |
| `cloudflare_dns_update` | Actualiza un registro DNS por ID (pide permiso). |
| `cloudflare_dns_delete` | Elimina un registro DNS (pide permiso). |
| `cloudflare_workers_list` | Lista Workers de la cuenta. |
| `cloudflare_workers_deploy` | Empaqueta y despliega un Worker (pide permiso). |
| `cloudflare_pages_list` | Lista proyectos de Pages. |
| `cloudflare_pages_deploy` | Despliega un sitio estático en Pages (pide permiso). |
| `cloudflare_deploy` | Despliegue universal con detección automática Workers/Pages. |
| `cloudflare_api_request` | Petición cruda a la API v4 (`GET/HEAD` libres; el resto pide permiso). |

### Ejemplos de uso con el agente

- «Despliega este proyecto en Cloudflare» → detecta y usa `cloudflare_deploy`.
- «Crea un registro A para `app.ejemplo.com` apuntando a `192.0.2.10` con proxy» → `cloudflare_dns_create`.
- «Lista los registros DNS de ejemplo.com» → `cloudflare_dns_list`.
- «Lista mis proyectos de Pages» → `cloudflare_pages_list`.
- «Consulta mis Workers» → `cloudflare_workers_list`.

---

## Despliegues

### Workers

```sh
opencode-cloudflare deploy --tipo workers --proyecto /ruta/al/worker
```

- Empaqueta el entrypoint (`src/index.ts`, `index.js`, `main` de `wrangler.*`, etc.) con `esbuild` en formato ESM para Workers.
- Lee `wrangler.toml`, `wrangler.json` o `wrangler.jsonc`:
  - `vars` → bindings `plain_text`
  - `kv_namespaces`, `d1_databases`, `r2_buckets`, `services`, `queues`, `ai`, `browser`, `vectorize`, `hyperdrive`, `durable_objects`, `analytics_engine_datasets`
- Sube el módulo con `metadata` multipart a `PUT /accounts/{id}/workers/scripts/{name}`.
- Habilita `workers.dev` si la cuenta tiene subdominio y devuelve la URL.
- Las rutas personalizadas, cron triggers y migraciones de Durable Objects no se aplican automáticamente (se avisa en `warnings`).

### Pages (sitio estático)

```sh
opencode-cloudflare deploy --tipo pages --proyecto /ruta/al/sitio --build
```

- Detecta el directorio de salida: `pages_build_output_dir`, `dist`, `build`, `out`, `.output/public`, `public` o `index.html` en la raíz.
- Con `--build` ejecuta `npm run build` (o `--build-command`) antes de subir.
- Flujo Direct Upload por API:
  1. Crea el proyecto Pages si no existe.
  2. Obtiene el JWT de `upload-token`.
  3. Calcula `BLAKE3(base64(contenido) + extensión)` y toma 32 caracteres hex.
  4. `check-missing` → sube solo lo faltante en lotes → `upsert-hashes`.
  5. Crea el deployment multipart con `manifest`, `branch` y archivos especiales (`_headers`, `_redirects`, `_routes.json`) como partes de archivo.
- **Limitación:** `functions/` y `_worker.js` **no se empaquetan** en el despliegue directo; solo se publican archivos estáticos (se avisa en `warnings`). Para Pages Functions se necesita Wrangler en un equipo de escritorio.

### Simulación

```sh
opencode-cloudflare deploy --dry-run --json --proyecto /ruta/al/proyecto
```

---

## CLI

```sh
opencode-cloudflare <comando> [opciones]

conectar | connect        Conecta y guarda credenciales (entrada oculta)
configurar | configure    Selecciona cuenta activa o reconecta credenciales
estado | status           Estado de la conexión
desconectar | disconnect  Elimina credenciales guardadas
deploy | desplegar        Despliega Workers o Pages
ruta | path               Muestra dónde se guardan las credenciales
ayuda | help              Ayuda
version                   Versión
```

Opciones destacadas:

```sh
# Conectar sin interacción (lee el secreto de stdin)
printf '%s\n' "$TOKEN" | opencode-cloudflare conectar --token-stdin --cuenta <id>

# Estado en JSON
opencode-cloudflare estado --json

# Cambiar de cuenta
opencode-cloudflare configurar --cuenta <id|nombre>

# Desplegar Pages con build
opencode-cloudflare deploy --tipo pages --proyecto . --build --rama main

# Desplegar Worker con variables
opencode-cloudflare deploy --tipo workers --proyecto . --env API_URL=https://api.ejemplo.com
```

---

## Seguridad

- Los secretos nunca se imprimen en claras: el CLI y las herramientas los enmascaran (`ab12…yz90`).
- El archivo de credenciales se escribe de forma atómica con permisos `0600`; la carpeta con `0700`.
- **No pegues tokens en el chat**: quedarían en el historial de la sesión. Usa el diálogo de integraciones de OpenCode, `opencode-cloudflare conectar` o variables de entorno.
- `cloudflare_auth_connect` acepta secretos como parámetros por flexibilidad, pero devuelve una nota de seguridad avisando de que quedan en el historial.
- Las escrituras (`dns_create/update/delete`, `deploy`, `auth_disconnect`, `api_request` no-GET) pasan por `ctx.permission.assert`.
- `cloudflare_api_request` solo permite `https://api.cloudflare.com/client/v4/...`, rechaza `..` y métodos no soportados.
- El archivo de auth se guarda fuera de los proyectos, en `~/.config/opencode/cloudflare/auth.json`, por lo que no se sube por accidente con un repo.

---

## Estructura del repositorio

```
.
├── index.ts                 # Plugin OpenCode V2 (herramientas + comandos)
├── cli.mjs                  # CLI interactivo/JSON
├── lib/
│   ├── auth.mjs             # Resolución y guardado de credenciales
│   ├── integration.mjs      # Integración nativa OpenCode y sincronización de credenciales
│   ├── api.mjs              # Cliente API v4 (zonas, DNS, Workers, Pages, raw)
│   ├── config.mjs           # wrangler.toml/jsonc, detección de proyectos, MIME
│   └── deploy.mjs           # Despliegue directo Workers y Pages
├── vendor/                  # Bundles ESM de BLAKE3 y parser TOML
├── tools/package.json       # Dependencias runtime (esbuild, @noble/hashes, smol-toml)
├── rules/cloudflare-AGENTS.md # Regla global que se instala en OpenCode
├── bin/opencode-cloudflare  # Wrapper CLI para sh de Android
├── scripts/
│   ├── install.sh           # Instalador del plugin
│   └── build-vendor.mjs     # Regenera vendor/ desde tools/node_modules
├── test/mock-test.mjs       # Pruebas end-to-end contra API simulada
├── package.json
├── AGENTS.md
├── LICENSE
└── README.md
```

---

## Desarrollo y pruebas

```sh
npm run setup     # instala tools/ y regenera vendor/
npm test          # pruebas end-to-end con servidor simulado de Cloudflare
```

Las pruebas no usan credenciales reales: levantan un servidor HTTP local que imita la API de Cloudflare y verifican:

- Conexión con API Token y con Global API Key, enmascarado de secretos y permisos `0600`/`0700`.
- Listado de cuentas y selección de cuenta.
- Zonas y CRUD DNS.
- API cruda con sustitución de `{account_id}` y rechazo de hosts/métodos/rutas inválidas.
- Despliegue de Worker: bundle `esbuild`, metadata, bindings y subdominio.
- Despliegue de Pages: creación de proyecto, hashes BLAKE3, upload en base64, manifest, `_redirects` y deployment.

La integración con la interfaz de OpenCode se verificó contra el servidor local real: registro en `/api/integration`, formulario `authType`/`email`, conexión con API Token y Global API Key, cambio de credencial activa y desconexión con sincronización automática de `auth.json`.

---

## Licencia

MIT © 2026 jostyace
