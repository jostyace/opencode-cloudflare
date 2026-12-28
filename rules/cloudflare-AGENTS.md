# Cloudflare Plugin Rules (Global — OpenCode, Linux/macOS/Windows/Android)

When the `cloudflare` plugin is enabled, you have global Cloudflare access for all projects:
Workers, Pages, domains/DNS, and the full Cloudflare API v4.

## Authentication (OAuth MCP Recommended)

- The plugin registers `cloudflare-api` (`https://mcp.cloudflare.com/mcp`). Connect it from OpenCode's **Conectar/Integraciones → cloudflare-api → OAuth**. Cloudflare opens its official **Authorize application / Grant access to Cloudflare API** screen (`mcp.cloudflare.com/authorize`); choose **Full access** and authorize. OpenCode stores the OAuth credential and syncs it to `auth.json`; the plugin routes API calls through MCP `execute`/`whoami`.
- API Token / Global API Key (`Cloudflare` integration, template URL button, or `opencode-cloudflare conectar`) remain as fallback. In the UI you can also choose `Cloudflare` → **Abrir** to create an API token with prefilled permissions.

## Tools (namespace `cloudflare`)

- `cloudflare_auth_status` — check connection (OAuth MCP/API Token/Global Key), MCP server state, masked credentials, active account and accessible accounts.
- `cloudflare_auth_connect` — verify & store global credentials (prefer OAuth MCP via `cloudflare-api`; fallback to OpenCode integrations dialog, env vars, or hidden CLI prompt; passing secrets as tool parameters leaves them in session history).
- `cloudflare_account_select` — select the active account by ID or name.
- `cloudflare_auth_disconnect` — delete stored global credentials (asks permission; warns if an OpenCode UI credential remains active).
- `cloudflare_project_detect` — inspect a project locally: Workers vs Pages, suggested name, entrypoint, output dir, `wrangler.*`.
- `cloudflare_zones_list` — list zones/domains.
- `cloudflare_dns_list` / `cloudflare_dns_create` / `cloudflare_dns_update` / `cloudflare_dns_delete` — manage DNS records (mutations ask permission).
- `cloudflare_workers_list` / `cloudflare_workers_deploy` — list/deploy Workers.
- `cloudflare_pages_list` / `cloudflare_pages_deploy` — list/deploy Pages.
- `cloudflare_deploy` — universal deploy (auto-detects Workers or Pages).
- `cloudflare_api_request` — raw Cloudflare API v4 request (`{account_id}` is substituted; non-GET asks permission).

## Slash Commands

- `/cloudflare-estado` — shows connection status and accounts.
- `/cloudflare-conectar` — secure connect flow (uses env vars if present, otherwise gives instructions for the OpenCode integrations dialog and the terminal CLI).
- `/cloudflare-configurar` — shows accounts/active account and how to switch or reconnect.
- `/cloudflare-desconectar` — deletes stored credentials (warns if an OpenCode UI credential remains active).

## Secure Credential Handling (Mandatory)

1. Credentials are stored globally at `~/.config/opencode/cloudflare/auth.json` (`0600`, dir `0700`). Never print or echo the token, Global API Key, or full file contents in chat/tool output.
2. **Never ask the user to paste a token or Global API Key into the chat** unless they insist. Preferred: connect OAuth MCP from OpenCode's **Conectar/Integraciones → cloudflare-api → OAuth** and choose **Full access** on Cloudflare's authorization screen. Fallback: **Conectar/Integraciones → Cloudflare** (the **Abrir** button opens Cloudflare's official token-creation screen with Workers/Pages/DNS/zone/account permissions pre-selected), or run in a terminal:
   ```sh
   opencode-cloudflare conectar
   ```
   (From the prompt they can also use `!opencode-cloudflare conectar`.) Hidden input is supported there.
3. Preferred auth: API Token. Support both API Token and Global API Key + email. Env fallbacks: `CLOUDFLARE_API_TOKEN` or `CLOUDFLARE_EMAIL` + `CLOUDFLARE_GLOBAL_API_KEY`, plus `CLOUDFLARE_ACCOUNT_ID`.
4. If `cloudflare_auth_status` shows not connected, guide the user to connect (integrations dialog or CLI) instead of guessing credentials. The native integration also appears in `opencode auth list` as `Cloudflare`; disconnecting it in the UI deletes `auth.json`. CLI/`/cloudflare-desconectar` cannot delete OpenCode-stored credentials, so mention disconnecting there too if a UI credential is active.

## Deployment Workflow

1. Call `cloudflare_auth_status`; if multiple accounts and none active, ask the user to choose, or list accounts and call `cloudflare_account_select`.
2. Call `cloudflare_project_detect` (or pass the absolute project directory explicitly to deploy tools; the default may be the plugin location, so prefer passing `projectDir` = current workspace).
3. To deploy:
   - Workers: `cloudflare_workers_deploy` (esbuild bundles TS/JS, reads `wrangler.toml/jsonc` vars & bindings, uploads the module, enables `workers.dev`). The plugin does not use Wrangler/workerd (they do not run on Android ARM64 and are unnecessary anywhere); use the plugin tools instead of `npx wrangler` or `npm install wrangler`.
   - Pages (static): `cloudflare_pages_deploy` (Direct Upload via API: upload-token JWT, BLAKE3 hashes, check-missing/upload/upsert-hashes, multipart deployment). Use `build: true` when the project needs `npm run build` and the output dir is missing.
   - Pages Functions (`functions/`) and `_worker.js` are NOT bundled by the direct deploy; warn the user that only static files are published.
4. Secrets in tool output must stay masked. Deployment results (`url`, deployment id) can be shared.

## DNS & Destructive Operations

- Always list before updating/deleting to get exact zone names and record IDs.
- Confirm with the user before deleting DNS records, disconnecting auth, or making broad/destructive raw API writes.
- `cloudflare_dns_*` and non-GET `cloudflare_api_request` trigger permission prompts automatically; let them run so the user can approve.

## CLI (`opencode-cloudflare`)

```sh
opencode-cloudflare conectar               # connect (hidden input for token/key)
opencode-cloudflare estado                 # status
opencode-cloudflare configurar             # choose active account (--cuenta <id|nombre>)
opencode-cloudflare desconectar            # remove stored credentials
opencode-cloudflare deploy [--tipo auto|workers|pages] [--proyecto DIR] [--build] [--dry-run] [--json]
opencode-cloudflare ruta                   # show credential file location
```

`opencode auth list` shows both `cloudflare-api` (OAuth MCP) and `Cloudflare` (API Token/Global Key) credentials stored by the OpenCode UI; credentials added there sync into `auth.json` and are removed from it when disconnected in the UI. Disconnecting only via CLI/slash removes `auth.json` but not the OpenCode credential, so instruct the user to disconnect in the UI too if it remains active.

Plugin source lives in `~/.config/opencode/plugins/cloudflare/` (or `$OPENCODE_CONFIG_DIR/plugins/cloudflare`); never modify OpenCode's bundled runtime binaries.
