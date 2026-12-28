# AGENTS.md — opencode-cloudflare

Guidance for AI agents and contributors working on this repository.

## Project

Global **Cloudflare plugin for OpenCode V2** (plugin id `cloudflare`) + companion CLI `opencode-cloudflare`.
It provides authentication, accounts/zones/DNS, Workers and Pages deployment, and raw Cloudflare API v4 access from every OpenCode project without per-project configuration.

Primary auth is **OAuth MCP** through Cloudflare's official remote MCP server (`https://mcp.cloudflare.com/mcp`, auto-registered as `cloudflare-api`), which opens Cloudflare's **Authorize application / Grant access to Cloudflare API** screen and routes API operations through MCP `execute`/`whoami`. API Token / Global API Key remain as fallback (`Cloudflare` integration + `opencode-cloudflare conectar`).

Cross-platform runtime: **Linux, macOS, Windows and native Android ARM64 (Bionic)** with Node.js >= 20. Android ARM64 is the primary dev/test target; installers and wrappers must stay portable across POSIX shells, Windows PowerShell/cmd and Bionic.

## Setup & Test Commands

```sh
npm run setup        # install tools/ deps and rebuild vendor/*.mjs
npm test             # end-to-end tests against a local mock Cloudflare API (no real credentials)
sh scripts/install.sh  # POSIX install (Linux/macOS/Android/Git Bash): ~/.config/opencode/plugins/cloudflare + rules + CLI wrapper
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install.ps1  # Windows install (or scripts/install.cmd)
opencode reload      # hot-reload OpenCode config/plugins after local edits
```

Tests live in `test/mock-test.mjs`. They spin up a local HTTP server, rewrite `https://api.cloudflare.com` to it via a patched `fetch`, and verify auth, DNS, raw API, Workers deploy and Pages Direct Upload. Keep them credential-free and deterministic.

## Architecture & Key Files

- `index.ts` — OpenCode V2 plugin entry (`Plugin.define`, `ctx.tool.transform`, `ctx.command.transform`). Registers namespace `cloudflare` with 16 tools and 4 slash commands; in `setup(ctx)` also registers the native integration, syncs auth on startup, and starts the credential watcher.
- `lib/auth.mjs` — stored auth at `~/.config/opencode/cloudflare/auth.json` (`0600`, dir `0700`), env fallback, masking, honors `OPENCODE_CLOUDFLARE_CONFIG_DIR` / `OPENCODE_CONFIG_DIR` / `XDG_CONFIG_HOME`.
- `lib/integration.mjs` — native OpenCode integration `cloudflare` (`ctx.integration.transform`), key method form (`authType` select + external token-template link + conditional `email`), `syncCloudflareAuthFromOpenCode`, `hasActiveCloudflareConnection`, and `watchCloudflareCredentials` (`credential.updated` / `credential.switched` / `server.connected`).
- `lib/mcp.mjs` — registers remote MCP server `cloudflare-api` via `ctx.mcp.transform`, computes `mcpIntegrationId` (`mcp_` + sha1(`${name}\0${url}`).slice(0,16)), syncs/refreshes OAuth MCP credentials into `auth.json`, watches MCP credential events, and calls MCP `execute`/`whoami` over stateless Streamable HTTP (`tools/call`, JSON-RPC, JSON or SSE response).
- `lib/api.mjs` — fetch wrapper for `https://api.cloudflare.com/client/v4`, pagination, auth verification, accounts, zones, DNS, Workers upload, Pages projects/upload, raw API.
- `lib/config.mjs` — `wrangler.toml/json/jsonc` parsing, project type detection (Workers vs Pages), Worker metadata/bindings from wrangler config, recursive file walk, MIME map.
- `lib/deploy.mjs` — `deployWorker` (esbuild bundle + upload + workers.dev enable), `deployPages` (Direct Upload multipart flow), `deployAuto`, `detectDeployTarget`.
- `cli.mjs` — CLI (`conectar`, `configurar`, `estado`, `desconectar`, `deploy`, `ruta`), hidden input using raw TTY mode.
- `vendor/blake3.mjs`, `vendor/toml.mjs` — prebundled ESM deps; regenerate with `npm run build:vendor`.
- `rules/cloudflare-AGENTS.md` — runtime rule installed to `~/.config/opencode/rules/`; instructs OpenCode agents on safe usage.
- `scripts/install.sh` — portable POSIX `#!/bin/sh` installer; resolves `OPENCODE_CONFIG_DIR` / `$XDG_CONFIG_HOME/opencode` / `~/.config/opencode`, installs deps with `npm ci --omit=dev`, and picks the CLI bin dir (`$PREFIX/bin`, `~/.local/bin`, or Android app `$HOME/usr/bin`).
- `scripts/install.ps1` / `scripts/install.cmd` — Windows PowerShell installer (same layout, `.cmd` CLI wrapper).
- `bin/opencode-cloudflare` — portable POSIX `#!/bin/sh` wrapper that resolves the plugin dir (`OPENCODE_CLOUDFLARE_PLUGIN_DIR` / `OPENCODE_CONFIG_DIR` / `$XDG_CONFIG_HOME` / `~/.config`) and runs `cli.mjs`.
- `bin/opencode-cloudflare.cmd` — Windows cmd wrapper (`opencode-cloudflare.cmd`) with the same path resolution.

## Invariants (Do Not Break)

### Cross-platform & Android

- Never depend on Wrangler or `workerd` at runtime. `workerd` is unsupported on Android ARM64 (`Unsupported platform: android arm64 LE`). Workers are bundled with `esbuild` and Pages use Direct Upload API calls, which works on every OS.
- Never modify OpenCode's bundled runtime binaries/directories.
- No hardcoded Android-only paths or shells in runtime code or installers. Use `$HOME`, `$XDG_CONFIG_HOME`, `$PREFIX` when set, `process.platform`, and `existsSync` checks. `lib/deploy.mjs` chooses `cmd.exe` on Windows and `/bin/sh` or `sh` elsewhere, building a portable `PATH` with `path.delimiter`.
- Code must also run on Android Bionic libc; avoid glibc-only binaries. `esbuild` ships platform-specific binaries via npm optional dependencies.
- Node ESM only (`.mjs` libs + `"type": "module"` root package). `lib/deploy.mjs` imports esbuild from `../tools/node_modules/esbuild/lib/main.js`; keep the `tools/` directory adjacent to `lib/`.

### Security

- Never print raw tokens, Global API Keys, or full `auth.json` contents in tool output, CLI output, logs, or errors. Only masked values from `publicAuthInfo`/`maskSecret`.
- Write `auth.json` atomically (`tmp` + rename) with mode `0600`; directory mode `0700`.
- Do not ask users to paste secrets into chat; prefer **OAuth MCP** (`Conectar/Integraciones → cloudflare-api → OAuth`, Cloudflare authorize screen, choose **Full access**), then the native `Cloudflare` API Token/Global Key dialog, `opencode-cloudflare conectar` (hidden TTY input), or env vars: `CLOUDFLARE_API_TOKEN`, or `CLOUDFLARE_EMAIL` + `CLOUDFLARE_GLOBAL_API_KEY`, plus `CLOUDFLARE_ACCOUNT_ID`.
- Never log or return raw secrets from integration sync; only statuses/messages. Preserve existing selected account only when the synced credential matches exactly.
- Mutating/destructive tools must call `ctx.permission.assert(...)` (via `assertPermission`): DNS writes/deletes, deploy, auth disconnect, non-GET `cloudflare_api_request`.
- Raw API only targets `https://api.cloudflare.com/client/v4`; reject `..`, unsupported methods, and foreign hosts.

### Pages Direct Upload

- Hash formula: `blake3(base64(fileBytes) + extensionWithoutDot)` hex, first 32 chars (`^[0-9a-f]{32}$`).
- Manifest keys MUST start with `/`; otherwise routes return 404.
- Order: `GET upload-token` → `POST /pages/assets/check-missing` → upload missing via `POST /pages/assets/upload` (array of `{ key, value(base64), metadata:{contentType}, base64:true }`) → `POST /pages/assets/upsert-hashes` → `POST .../pages/projects/{name}/deployments` multipart with `manifest` as a plain text field (NOT a Blob/file part).
- `_headers`, `_redirects`, `_routes.json` must be sent as file parts with filenames, not plain fields.
- `functions/` and `_worker.js` are not bundled in direct upload; skip `_worker.js` and warn. Only static files are deployed.
- File limit 25 MiB; batch uploads under ~50 MB.

### Workers Deploy

- esbuild options: `bundle: true`, `format: "esm"`, `platform: "neutral"`, `mainFields: ["browser","module","main"]`, `conditions: ["workerd","worker","browser"]`, `target: "es2022"`, `external: ["node:*","cloudflare:*"]`. Only a single output JS module is accepted; reject multi-file outputs.
- Upload via `PUT /accounts/{id}/workers/scripts/{name}` with multipart fields `metadata` (JSON) and `worker.mjs`.
- `metadata.main_module` must be `"worker.mjs"`. Bindings from wrangler config + `envVars` are merged (envVars override same-name binding). `compatibility_date` defaults to today.
- After upload, enable subdomain via `POST .../subdomain` if account has a `workers.dev` subdomain.

### OpenCode V2 Plugin API

- Entry shape: `Plugin.define({ id: "cloudflare", async setup(ctx) { ... } })`.
- Tools: `ctx.tool.transform((editor) => { editor.namespace({name:"cloudflare", description}); editor.add({ name, description, input, options: { namespace: "cloudflare", codemode: true }, execute }) })`. Effective tool name is `cloudflare_<name>`.
- Tool execute returns `{ content: string }`; errors are caught and returned as `❌ ...` strings, not thrown.
- Commands: `ctx.command.transform((editor) => editor.add({ name: "cloudflare-estado", description, execute }))`. Command names include the `cloudflare-` prefix. Prefer `ctx.session.synthetic({sessionID, text})` with fallback to `ctx.session.prompt({...prompt, sessionID, text, delivery})`.
- Permission call shape: `ctx.permission.assert({ sessionID: context.sessionID, agent: context.agent, source: { type: "tool", messageID: context.messageID, id: context.id }, action, resources, save })`.
- Prefer passing explicit `projectDir` to deploy tools; `ctx.location.directory` may be the plugin location rather than the user's workspace in some setups.

### Cloudflare MCP OAuth

- `MCP_SERVER_NAME = "cloudflare-api"`, `MCP_SERVER_URL = "https://mcp.cloudflare.com/mcp"`, `MCP_INTEGRATION_ID = "mcp_857f08ea49cdfaf2"` (computed `mcp_` + sha1(`${name}\0${url}`).slice(0,16)). OpenCode creates the OAuth integration and method automatically when the remote MCP server is registered via `ctx.mcp.transform`; it uses CIMD `https://opencode.ai/oauth/opencode/client.json`, PKCE S256 and loopback callback. The browser screen is Cloudflare's `Authorize application / Grant access to Cloudflare API` at `mcp.cloudflare.com/authorize`; user must pick **Full access**.
- The MCP access token is only valid for `mcp.cloudflare.com` (not a direct `api.cloudflare.com` token). `lib/api.mjs` routes `cfRequest` through MCP `execute` (`cloudflare.request`) when auth is `authType: "oauth"`, serializing JSON bodies and multipart `FormData` as base64 into `formParts`; custom headers (e.g. Pages upload JWT) are passed through `headers`. `verifyAuth` for OAuth calls MCP `whoami`, never `/user/tokens/verify` (which returns 401 for OAuth).
- OAuth token refresh: `lib/mcp.mjs` refreshes expired/401 tokens against `https://mcp.cloudflare.com/token` (`grant_type=refresh_token`, client_id from credential metadata/CIMD) and persists to `auth.json`; `syncMcpOAuthFromOpenCode` watches `credential.updated`/`credential.switched`/`server.connected` for the MCP integration. Do not let a stale OpenCode credential overwrite a newer refreshed token in `auth.json` (compare `oauthCredentialId` and `oauthExpiresAt`).
- MCP execute calls pass `truncate: false` so JSON results are not truncated into invalid JSON. Stateless legacy `tools/call` requests (no initialize/session) are accepted by Cloudflare MCP; responses may be JSON or SSE `data:` frames.

### OpenCode Native Integration (Settings / Auth UI)

- Integration id `cloudflare`, name `Cloudflare`; registered with `ctx.integration.transform`: `editor.update("cloudflare", i => { i.name = "Cloudflare" })` + `editor.method.update({ integrationID: "cloudflare", method: { type: "key", label, form } })`. OpenCode allows only one key method per integration, so `authType` (select `api_token`/`global_key`), a `type: "external"` form field (renders an **Abrir/Open** button that opens the URL in the browser plus a **He completado/Finished** button; must only use schema fields `key,type,url,title,description` and does not support `when`), and conditional `email` (`when: [{ key: "authType", op: "eq", value: "global_key" }]`) live in the method `form`, followed by the standard key field.
- `CLOUDFLARE_TOKEN_TEMPLATE_URL` / `cloudflareTokenTemplateUrl()` uses Cloudflare's official API token template URL (`https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=...&accountId=*&zoneId=all&name=...`) with permissions `workers_scripts` edit, `page` edit, `zone` read, `dns` edit, `account_settings` read. Keep in sync with `README.md` and the guard-rail test in `test/mock-test.mjs`.
- Credentials saved from the UI live in OpenCode's credential store (SQLite); `lib/integration.mjs` mirrors the active connection into `auth.json` so `lib/api.mjs` and `cli.mjs` keep working. Mapping: key credential `{ type: "key", key, metadata: answer }` → `apiToken` or `{ email, globalApiKey }`; account fields are preserved only if secret/email match.
- Startup sync uses `onEmpty: "keep"` so a CLI-only auth is not erased. `credential.updated` sync uses `onEmpty: "delete"` so disconnecting the UI connection deletes `auth.json`. `credential.switched` syncs the newly active credential. Subscription is via `ctx.event.subscribe({ types, signal })`, abort on plugin cleanup.
- The plugin API cannot delete OpenCode credentials; `auth_disconnect` / `/cloudflare-desconectar` warn via `hasActiveCloudflareConnection(ctx)` if a UI credential remains active. Tests with the real server should use fake secrets and clean up via `DELETE /api/credential/{id}` plus removing `auth.json`.

## Conventions

- User-facing text and CLI output are in **Spanish**; code identifiers/comments are English.
- Keep zero-config global discovery: do not require editing `opencode.json`; plugin auto-loads from `~/.config/opencode/plugins/cloudflare/`.
- When adding dependencies, update `tools/package.json` and re-vendor pure-JS deps into `vendor/` via `scripts/build-vendor.mjs` (commit `vendor/`, never commit `node_modules/`).
- Keep `README.md` tool/command tables in sync with `index.ts` and `cli.mjs`.
- After edits: run `node --check` on changed `.mjs` files, `npm test`, `opencode reload`, and verify `/api/plugin` and `/api/command` include the cloudflare entries.
