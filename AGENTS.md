# AGENTS.md — opencode-cloudflare

Guidance for AI agents and contributors working on this repository.

## Project

Global **Cloudflare plugin for OpenCode V2** (plugin id `cloudflare`) + companion CLI `opencode-cloudflare`.
It provides authentication, accounts/zones/DNS, Workers and Pages deployment, and raw Cloudflare API v4 access from every OpenCode project without per-project configuration.

Primary target runtime: **native Android ARM64 (Bionic)** with Node.js >= 20. It must also work on Linux/macOS.

## Setup & Test Commands

```sh
npm run setup        # install tools/ deps and rebuild vendor/*.mjs
npm test             # end-to-end tests against a local mock Cloudflare API (no real credentials)
sh scripts/install.sh  # install into ~/.config/opencode/plugins/cloudflare + rules + CLI wrapper
opencode reload      # hot-reload OpenCode config/plugins after local edits
```

Tests live in `test/mock-test.mjs`. They spin up a local HTTP server, rewrite `https://api.cloudflare.com` to it via a patched `fetch`, and verify auth, DNS, raw API, Workers deploy and Pages Direct Upload. Keep them credential-free and deterministic.

## Architecture & Key Files

- `index.ts` — OpenCode V2 plugin entry (`Plugin.define`, `ctx.tool.transform`, `ctx.command.transform`). Registers namespace `cloudflare` with 16 tools and 4 slash commands.
- `lib/auth.mjs` — stored auth at `~/.config/opencode/cloudflare/auth.json` (`0600`, dir `0700`), env fallback, masking, `OPENCODE_CLOUDFLARE_CONFIG_DIR`.
- `lib/api.mjs` — fetch wrapper for `https://api.cloudflare.com/client/v4`, pagination, auth verification, accounts, zones, DNS, Workers upload, Pages projects/upload, raw API.
- `lib/config.mjs` — `wrangler.toml/json/jsonc` parsing, project type detection (Workers vs Pages), Worker metadata/bindings from wrangler config, recursive file walk, MIME map.
- `lib/deploy.mjs` — `deployWorker` (esbuild bundle + upload + workers.dev enable), `deployPages` (Direct Upload multipart flow), `deployAuto`, `detectDeployTarget`.
- `cli.mjs` — CLI (`conectar`, `configurar`, `estado`, `desconectar`, `deploy`, `ruta`), hidden input using raw TTY mode.
- `vendor/blake3.mjs`, `vendor/toml.mjs` — prebundled ESM deps; regenerate with `npm run build:vendor`.
- `rules/cloudflare-AGENTS.md` — runtime rule installed to `~/.config/opencode/rules/`; instructs OpenCode agents on safe usage.
- `bin/opencode-cloudflare` — POSIX `/system/bin/sh` wrapper that runs `cli.mjs` with `$PREFIX/bin/node` on PATH.

## Invariants (Do Not Break)

### Platform / Android

- Never depend on Wrangler or `workerd` at runtime. `workerd` is unsupported on Android ARM64 (`Unsupported platform: android arm64 LE`). This is why Workers are bundled with `esbuild` and Pages use Direct Upload API calls.
- Do not modify `/data/user/0/com.oc.ide/files/runtime/bin/`.
- Code runs on Bionic libc; avoid glibc-only binaries. `esbuild` ships an android-arm64 binary via npm optional dependency.
- Node ESM only (`.mjs` libs + `"type": "module"` root package). `lib/deploy.mjs` imports esbuild from `../tools/node_modules/esbuild/lib/main.js`; keep the `tools/` directory adjacent to `lib/`.

### Security

- Never print raw tokens, Global API Keys, or full `auth.json` contents in tool output, CLI output, logs, or errors. Only masked values from `publicAuthInfo`/`maskSecret`.
- Write `auth.json` atomically (`tmp` + rename) with mode `0600`; directory mode `0700`.
- Do not ask users to paste secrets into chat; prefer `opencode-cloudflare conectar` (hidden TTY input) or env vars: `CLOUDFLARE_API_TOKEN`, or `CLOUDFLARE_EMAIL` + `CLOUDFLARE_GLOBAL_API_KEY`, plus `CLOUDFLARE_ACCOUNT_ID`.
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

## Conventions

- User-facing text and CLI output are in **Spanish**; code identifiers/comments are English.
- Keep zero-config global discovery: do not require editing `opencode.json`; plugin auto-loads from `~/.config/opencode/plugins/cloudflare/`.
- When adding dependencies, update `tools/package.json` and re-vendor pure-JS deps into `vendor/` via `scripts/build-vendor.mjs` (commit `vendor/`, never commit `node_modules/`).
- Keep `README.md` tool/command tables in sync with `index.ts` and `cli.mjs`.
- After edits: run `node --check` on changed `.mjs` files, `npm test`, `opencode reload`, and verify `/api/plugin` and `/api/command` include the cloudflare entries.
