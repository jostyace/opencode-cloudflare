# OpenCode Cloudflare Plugin

Plugin global para **OpenCode V2** que añade gestión completa de **Cloudflare** desde cualquier proyecto: autenticación, cuentas, zonas, DNS, **Workers**, **Pages**, despliegues directos y acceso a la API v4.

Usa como flujo principal el **servidor MCP oficial de Cloudflare** (`https://mcp.cloudflare.com/mcp`) con OAuth y la **pantalla oficial de autorización de Cloudflare** (igual que Antigravity/MCP), y mantiene **API Token / Global API Key** como respaldo. Funciona en **Linux, macOS, Windows y Android ARM64 (Bionic/Termux/OpenCode)** sin PRoot, sin Wrangler y sin `workerd`.

> **¿Le estás dando el repo a tu OpenCode?** En la sección [Instalación](#instalación) hay un prompt listo para copiar que cualquier agente puede ejecutar para instalarlo y verificarlo solo.

---

## Características

- **OAuth MCP (recomendado):**
  - El plugin registra automáticamente el servidor MCP remoto `cloudflare-api` en OpenCode (`ctx.mcp.transform`).
  - Al conectar desde **Conectar/Integraciones → `cloudflare-api` → OAuth** se abre la pantalla oficial de Cloudflare **Authorize application / Grant access to Cloudflare API** (`mcp.cloudflare.com/authorize?...`), donde se elige **Full access** y se autoriza.
  - Usa el **Client ID Metadata Document (CIMD)** de OpenCode (`https://opencode.ai/oauth/opencode/client.json`) y callback loopback; no hace falta registrar una app OAuth.
  - OpenCode guarda la sesión OAuth, la refresca y la sincroniza con `auth.json`; las herramientas del plugin y el CLI enrutan las llamadas a la API por las herramientas MCP `execute`/`whoami` del servidor Cloudflare.
- **Autenticación de respaldo** (sirve para todos los proyectos):
  - **API Token** o **Global API Key + email** mediante integración nativa `Cloudflare`, plantilla oficial con permisos preconfigurados o `opencode-cloudflare conectar`.
  - Variables de entorno `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_EMAIL` + `CLOUDFLARE_GLOBAL_API_KEY`.
- **Integración nativa con OpenCode:** `cloudflare-api` (OAuth MCP) y `Cloudflare` (API Token/Global Key) aparecen en el diálogo de conexión de integraciones y en `opencode auth list`. Conectar, cambiar de credencial o desconectar desde la UI se sincroniza automáticamente con el plugin.
- **Almacenamiento seguro:** `~/.config/opencode/cloudflare/auth.json` con permisos `0600` (carpeta `0700`), secretos siempre enmascarados en salidas.
- **16 herramientas** para el agente (`cloudflare_*`) con Code Mode; funcionan con OAuth MCP o con API Token.
- **4 comandos slash**: `/cloudflare-estado`, `/cloudflare-conectar`, `/cloudflare-configurar`, `/cloudflare-desconectar`.
- **Gestión DNS:** listar zonas, listar/crear/actualizar/eliminar registros DNS.
- **Workers:** detectar entrypoint, empaquetar TypeScript/JavaScript con `esbuild`, aplicar `vars` y bindings de `wrangler.toml/jsonc`, subir el módulo y habilitar `workers.dev`.
- **Pages:** Direct Upload real por API (crea el proyecto si no existe, hashes BLAKE3, `check-missing`, `upload`, `upsert-hashes`, manifest multipart, `_headers`/`_redirects`/`_routes.json`).
- **API completa:** `cloudflare_api_request` para cualquier endpoint v4 (`{account_id}` se sustituye automáticamente).
- **Permisos:** las operaciones destructivas o de escritura piden confirmación mediante el sistema de permisos de OpenCode.
- **Regla global** (`rules/cloudflare-AGENTS.md`) que instruye al agente sobre el uso seguro de las credenciales y el flujo de despliegue.

---

## Requisitos

- **OpenCode V2** (probado en `v2.4.1`); el plugin usa `ctx.integration` y `ctx.mcp`, disponibles en OpenCode V2 reciente.
- **Node.js >= 20** en el `PATH` (probado en `v26`).
- **npm** solo para instalar dependencias de `tools/` (`esbuild`, `@noble/hashes`, `smol-toml`).
- Una cuenta de Cloudflare. Con **OAuth MCP** no necesitas crear tokens manualmente; como respaldo puedes usar **API Token** o **Global API Key + email**.
- Sistema operativo: **Linux, macOS, Windows (PowerShell 5.1+ o Git Bash/WSL) y Android** (app OpenCode, Bionic o Termux). El instalador elige automáticamente rutas, shell y wrapper de CLI para cada uno.

> **Nota Android:** Wrangler y `workerd` no funcionan de forma nativa en Android ARM64. Este plugin no los usa: empaqueta Workers con `esbuild` y usa el MCP oficial de Cloudflare o la API REST directamente.

---

## Instalación

### Prompt listo para darle a tu OpenCode

Copia esto en cualquier OpenCode (Linux, macOS, Windows o Android) para que instale y verifique el plugin por ti:

```text
Instala el plugin de Cloudflare desde https://github.com/jostyace/opencode-cloudflare en mi OpenCode:
1. Clónalo en una carpeta temporal.
2. Ejecuta `sh scripts/install.sh` (Linux/macOS/Android/Git Bash) o `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install.ps1` (Windows).
3. Ejecuta `opencode reload` y espera unos segundos.
4. Verifica que `/api/plugin` incluya `cloudflare` activo, `/api/mcp` incluya `cloudflare-api` y `/api/command` incluya `cloudflare-estado`.
5. Si algo falla, revisa los logs de OpenCode y corrige el problema.
6. Al terminar, indícame que conecte en Conectar/Integraciones → cloudflare-api → OAuth y elija «Full access» en la pantalla de Cloudflare.
```

### 1. Clonar e instalar (manual)

**Linux, macOS, Android (app OpenCode, Bionic o Termux), Git Bash/WSL:**

```sh
git clone https://github.com/jostyace/opencode-cloudflare.git
cd opencode-cloudflare
sh scripts/install.sh
```

**Windows (PowerShell 5.1+):**

```powershell
git clone https://github.com/jostyace/opencode-cloudflare.git
cd opencode-cloudflare
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
# o simplemente: .\scripts\install.cmd
```

El instalador es portable y hace lo mismo en todos los sistemas:
1. Detecta la configuración de OpenCode (`OPENCODE_CONFIG_DIR`, `$XDG_CONFIG_HOME/opencode` o `~/.config/opencode`) y copia el plugin a `.../plugins/cloudflare/` (descubierto automáticamente por OpenCode, sin editar `opencode.json`).
2. Copia la regla global a `.../rules/cloudflare-AGENTS.md`.
3. Comprueba **Node.js >= 20** y **npm** antes de tocar la instalación; instala `tools/` de forma reproducible con `npm ci --omit=dev` (incluido el binario `esbuild` para tu plataforma). Se puede omitir con `--skip-deps` / `-SkipDeps`.
4. Instala el CLI `opencode-cloudflare` (wrapper POSIX sh o `.cmd` en Windows) en `$PREFIX/bin` si existe, `~/.local/bin` en Linux/macOS o `~/usr/bin` en la app Android sin `PREFIX`.
5. Si el plugin ya estaba instalado en el mismo directorio, no intenta copiarse sobre sí mismo; actualiza el resto correctamente.

Variables opcionales del instalador: `OPENCODE_CONFIG_DIR`, `OPENCODE_CLOUDFLARE_PLUGIN_DIR`, `OPENCODE_CLOUDFLARE_RULES_DIR`, `OPENCODE_CLOUDFLARE_BIN_DIR` y `OPENCODE_CLOUDFLARE_SKIP_DEPS=1`.

Después recarga OpenCode:

```sh
opencode reload
```

Si `~/.local/bin` no está en tu `PATH`, el instalador te avisará y te indicará cómo añadirlo (o usa directamente `node <config>/plugins/cloudflare/cli.mjs`).

### Instalación manual

```sh
mkdir -p ~/.config/opencode/plugins/cloudflare/tools ~/.config/opencode/rules
cp -R index.ts cli.mjs package.json lib vendor ~/.config/opencode/plugins/cloudflare/
cp tools/package.json tools/package-lock.json ~/.config/opencode/plugins/cloudflare/tools/
(cd ~/.config/opencode/plugins/cloudflare/tools && npm ci --omit=dev)
cp rules/cloudflare-AGENTS.md ~/.config/opencode/rules/
mkdir -p ~/.local/bin   # en Android con PREFIX: "$PREFIX/bin"
cp bin/opencode-cloudflare ~/.local/bin/opencode-cloudflare   # Windows: bin/opencode-cloudflare.cmd
chmod +x ~/.local/bin/opencode-cloudflare
```

### Verificar instalación

```sh
opencode reload
opencode api get /api/plugin        # debe aparecer "cloudflare" activo
opencode api get /api/mcp           # debe aparecer "cloudflare-api" (pending / needs_auth / connected)
opencode api get /api/integration   # debe aparecer "cloudflare" y "cloudflare-api" (mcp_...)
opencode api get /api/command       # debe listar cloudflare-estado, etc.
opencode-cloudflare version         # 2.1.0
```

En Windows el CLI es `opencode-cloudflare.cmd`; también puedes ejecutar `node "$env:USERPROFILE\.config\opencode\plugins\cloudflare\cli.mjs" version`. Si el servidor de OpenCode no está en el puerto por defecto, `opencode api` usa su configuración automáticamente.

---

## Conectar tu cuenta

### OAuth MCP — pantalla oficial de Cloudflare (recomendado)

El plugin registra automáticamente el servidor MCP remoto `cloudflare-api` (`https://mcp.cloudflare.com/mcp`, Code Mode activado). OpenCode crea la integración OAuth `mcp_...`:

1. Abre el diálogo de conexión de integraciones de OpenCode (**Conectar proveedor** / **Connect provider** o el botón de conectar del inicio) y busca **`cloudflare-api`** en el grupo **Servicios**.
2. Elige el método **OAuth** (`cloudflare-api`). OpenCode abrirá el navegador en:
   ```
   https://mcp.cloudflare.com/authorize?response_type=code&client_id=https%3A%2F%2Fopencode.ai%2Foauth%2Fopencode%2Fclient.json&code_challenge_method=S256&redirect_uri=http%3A%2F%2F127.0.0.1%3A<puerto>%2Fcallback&scope=user%3Aread+account%3Aread+offline_access&resource=https%3A%2F%2Fmcp.cloudflare.com%2Fmcp
   ```
   Es la misma pantalla **Authorize application / Grant access to Cloudflare API** de Antigravity; el cliente visible será **opencode** (Unverified client) porque OpenCode usa su propio Client ID Metadata Document.
3. En **Base scopes** elige **Full access** para permitir Workers, Pages, DNS y cuenta, y pulsa autorizar/conceder acceso.
4. OpenCode recibe el callback en `127.0.0.1`, intercambia el código, guarda la credencial OAuth, conecta `cloudflare-api` y la sincroniza automáticamente con `~/.config/opencode/cloudflare/auth.json`. El token se refresca automáticamente con `refresh_token`.
5. Las herramientas `cloudflare_*` y el CLI usan la sesión OAuth: las llamadas a la API se ejecutan a través de las herramientas MCP `execute` (`cloudflare.request`) y `whoami` del servidor oficial, incluyendo subidas multipart de Workers/Pages.
6. Para **desconectar**, elimina la conexión de `cloudflare-api` desde el mismo diálogo; el plugin borra `auth.json` automáticamente.

> Si el navegador no se abre o el callback falla, la interfaz de OpenCode permite pegar la URL de redirección manualmente. La integración también aparece en `opencode auth list` como `cloudflare-api`.

### API Token / Global API Key (respaldo)

También puedes usar la integración nativa **Cloudflare** o la terminal:

1. En **Conectar/Integraciones → Cloudflare**, elige **Tipo de autenticación**: `API Token` o `Global API Key + email`.
2. En el paso **Abrir Cloudflare y crear el API Token**, pulsa **Abrir** (o **Open**): se abre el panel oficial de Cloudflare con estos permisos ya seleccionados:
   - `Workers Scripts: Edit`
   - `Cloudflare Pages: Edit`
   - `Zone: Read`
   - `DNS: Edit`
   - `Account Settings: Read`
   El nombre del token aparece pre-rellenado como `OpenCode Cloudflare` y el ámbito es todas las cuentas/zonas (`accountId=*`, `zoneId=all`). Crea el token, cópialo y vuelve a OpenCode.
3. Vuelve a OpenCode, pulsa **He completado** y pega la credencial en el campo de clave.
4. Si elegiste Global API Key, escribe el **Email de Cloudflare** cuando aparezca el campo (la Global API Key también se puede copiar desde esa misma página de API Tokens).
5. La credencial queda guardada en el almacén de OpenCode y se sincroniza con `~/.config/opencode/cloudflare/auth.json`. Las llamadas van directamente a `api.cloudflare.com`.

> La sincronización es automática al arrancar el plugin y ante eventos de credenciales (`credential.updated` / `credential.switched`) de ambas integraciones. Si conectas API Token desde el CLI, hazlo también en la interfaz si quieres mantener ambos lados alineados; con OAuth MCP la fuente de verdad es OpenCode.

### Desde la terminal

Ejecuta en una **terminal** (la entrada de secretos es oculta):

```sh
opencode-cloudflare conectar
```

Te preguntará:
1. Tipo de autenticación: **API Token** o **Global API Key + email** (el CLI guarda credenciales de respaldo; para OAuth MCP usa la interfaz de OpenCode).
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
| `/cloudflare-estado` | Estado de la conexión (OAuth MCP o API Token), servidor `cloudflare-api`, cuenta activa, cuentas accesibles y verificación. |
| `/cloudflare-conectar` | Explica cómo conectar con OAuth MCP (pantalla oficial de Cloudflare, Full access) o con API Token/Global Key/teminal. |
| `/cloudflare-configurar` | Muestra cuentas/activa e indica cómo cambiarla o reconectar. |
| `/cloudflare-desconectar` | Elimina `auth.json` (avisa si queda una credencial activa en `cloudflare-api` o `Cloudflare` dentro de OpenCode). |

---

## Herramientas del agente (`cloudflare_*`)

| Herramienta | Descripción |
| --- | --- |
| `cloudflare_auth_status` | Estado de conexión (OAuth MCP/API Token/Global Key), estado del MCP `cloudflare-api`, credenciales enmascaradas, cuenta activa y verificación. |
| `cloudflare_auth_connect` | Prefiere OAuth MCP (Conectar/Integraciones → `cloudflare-api` → OAuth, Full access); como respaldo acepta API Token/Global Key, CLI o variables de entorno. |
| `cloudflare_account_select` | Selecciona la cuenta activa por ID o nombre. |
| `cloudflare_auth_disconnect` | Borra `auth.json` (pide permiso; avisa si queda credencial activa en OpenCode). |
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

# Si OpenCode está conectado con OAuth MCP, el CLI usa la sesión sincronizada en auth.json
# (y la refresca si expira). Para conectar OAuth MCP usa la interfaz de OpenCode.
conectar | connect        Conecta y guarda credenciales API Token/Global Key (entrada oculta)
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
- **No pegues tokens en el chat**: quedarían en el historial de la sesión. Usa OAuth MCP desde el diálogo de integraciones de OpenCode (recomendado), `opencode-cloudflare conectar` o variables de entorno.
- La sesión OAuth MCP se guarda en el almacén de OpenCode y se sincroniza con `auth.json` (`0600`, `refresh_token` incluido); nunca se imprimen tokens completos.
- El token OAuth del MCP solo se envía a `mcp.cloudflare.com`; las llamadas a la API se ejecutan dentro del servidor MCP oficial y nunca se exponen credenciales en los prompts.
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
│   ├── auth.mjs             # Resolución y guardado de credenciales (API Token/Global Key/OAuth MCP)
│   ├── integration.mjs      # Integración nativa OpenCode (API Token/Global Key) y sincronización
│   ├── mcp.mjs              # Servidor MCP cloudflare-api, OAuth MCP, refresh y cliente MCP execute/whoami
│   ├── api.mjs              # Cliente API v4 (directo o vía MCP según autenticación)
│   ├── config.mjs           # wrangler.toml/jsonc, detección de proyectos, MIME
│   └── deploy.mjs           # Despliegue directo Workers y Pages
├── vendor/                  # Bundles ESM de BLAKE3 y parser TOML
├── tools/package.json       # Dependencias runtime (esbuild, @noble/hashes, smol-toml)
├── rules/cloudflare-AGENTS.md # Regla global que se instala en OpenCode
├── bin/
│   ├── opencode-cloudflare      # Wrapper CLI POSIX (Linux/macOS/Android/Git Bash)
│   └── opencode-cloudflare.cmd  # Wrapper CLI Windows (cmd/PowerShell)
├── scripts/
│   ├── install.sh           # Instalador POSIX (Linux/macOS/Android/Git Bash)
│   ├── install.ps1          # Instalador Windows (PowerShell 5.1+)
│   ├── install.cmd          # Atajo Windows para install.ps1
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
- MCP: registro de `cloudflare-api`, cálculo de integration ID, sincronización OAuth con `auth.json`, enmascarado, refresh de token, `execute` vía MCP con respuestas SSE, verificación `whoami`, serialización FormData/base64 y reintento tras 401.

La integración con la interfaz de OpenCode se verificó contra el servidor local real: registro en `/api/integration` y `/api/mcp` (`cloudflare-api` con OAuth `mcp_857f08ea49cdfaf2`), URL de autorización `https://mcp.cloudflare.com/authorize` con CIMD de OpenCode, PKCE S256 y callback loopback; también el formulario `authType`/`email` y la sincronización de credenciales.

El instalador y los wrappers son multiplataforma: `scripts/install.sh` y `bin/opencode-cloudflare` usan POSIX `#!/bin/sh` con rutas basadas en `$HOME`/`$XDG_CONFIG_HOME`/`$PREFIX`; `scripts/install.ps1`, `scripts/install.cmd` y `bin/opencode-cloudflare.cmd` cubren Windows; `lib/deploy.mjs` usa `cmd.exe` en Windows y `/bin/sh` o `sh` en POSIX. No hay rutas ni credenciales personales en el repositorio.

---

## Licencia

MIT © 2026 jostyace
