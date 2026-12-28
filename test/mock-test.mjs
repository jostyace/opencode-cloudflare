#!/usr/bin/env node
// End-to-end tests against a local mock Cloudflare API. No real credentials required.
import http from "node:http"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const TMP = mkdtempSync(join(tmpdir(), "opencode-cloudflare-test-"))
const CFG = join(TMP, "cfg")
const FIX = join(TMP, "fixtures")
mkdirSync(CFG, { recursive: true })
chmodSync(CFG, 0o700)
process.env.OPENCODE_CLOUDFLARE_CONFIG_DIR = CFG
for (const key of [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_EMAIL",
  "CLOUDFLARE_GLOBAL_API_KEY",
  "CLOUDFLARE_API_KEY",
  "CLOUDFLARE_ACCOUNT_ID",
]) {
  delete process.env[key]
}

const importLocal = (rel) => import(pathToFileURL(join(ROOT, rel)).href)
const authMod = await importLocal("lib/auth.mjs")
const api = await importLocal("lib/api.mjs")
const deploy = await importLocal("lib/deploy.mjs")
const integration = await importLocal("lib/integration.mjs")
const mcp = await importLocal("lib/mcp.mjs")

// Fixtures
const workerProj = join(FIX, "worker")
mkdirSync(join(workerProj, "src"), { recursive: true })
writeFileSync(
  join(workerProj, "src/index.ts"),
  `export default {\n  async fetch(request: Request): Promise<Response> {\n    return new Response("Hola desde Worker " + new URL(request.url).pathname, { headers: { "content-type": "text/plain" } })\n  },\n}\n`,
)
writeFileSync(
  join(workerProj, "wrangler.toml"),
  `name = "demo-worker"\nmain = "src/index.ts"\ncompatibility_date = "2025-01-01"\n[vars]\nGREETING = "hola"\n`,
)
const siteProj = join(FIX, "site")
mkdirSync(join(siteProj, "dist/assets"), { recursive: true })
writeFileSync(
  join(siteProj, "package.json"),
  JSON.stringify({ name: "demo-site", scripts: { build: "node -e \"console.log('build ok')\"" } }),
)
writeFileSync(join(siteProj, "dist/index.html"), "<!doctype html><html><body><h1>Demo</h1></body></html>\n")
writeFileSync(join(siteProj, "dist/assets/app.css"), "body{color:red}")
writeFileSync(join(siteProj, "dist/_redirects"), "/old /new 301\n")

const log = []
const state = {
  workerMeta: null,
  workerCode: null,
  dns: [
    {
      id: "rec1",
      type: "A",
      name: "www.demo.com",
      content: "192.0.2.10",
      proxied: true,
      ttl: 1,
      priority: null,
      comment: null,
      tags: [],
      modified_on: "2026-01-01T00:00:00Z",
    },
  ],
  pagesUploaded: [],
  pagesManifest: null,
  pagesFormKeys: [],
  pagesRedirectsContent: null,
  mcpCalls: [],
  mcpTokenCalls: [],
}
const ZONE_ID = "0123456789abcdef0123456789abcdef"

function json(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(payload))
}
function success(res, result, extra = {}) {
  json(res, 200, { success: true, errors: [], messages: [], result, ...extra })
}
function cfError(res, status, code, message) {
  json(res, status, { success: false, errors: [{ code, message }], messages: [], result: null })
}
async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  return Buffer.concat(chunks)
}
function formDataFrom(req, body) {
  const headers = new Headers()
  for (const [k, v] of Object.entries(req.headers)) {
    if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v)
  }
  return new Response(body, { headers }).formData()
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, "http://127.0.0.1")
    const path = u.pathname.replace(/^\/client\/v4/, "")
    const method = req.method
    log.push(`${method} ${path}${u.search}`)
    const body = method === "GET" || method === "HEAD" ? Buffer.alloc(0) : await readBody(req)

    if (path === "/user/tokens/verify" && method === "GET") {
      return success(res, { id: "tok1", status: "active", expires_on: null })
    }
    if (path === "/user" && method === "GET") {
      return success(res, { id: "user1", email: "dev@example.com" })
    }
    if (path === "/accounts" && method === "GET") {
      return success(
        res,
        [
          { id: "acc123", name: "Mi Cuenta", type: "enterprise", created_on: "2025-01-01T00:00:00Z" },
          { id: "acc999", name: "Otra Cuenta", type: "standard", created_on: "2025-02-01T00:00:00Z" },
        ],
        { result_info: { page: 1, per_page: 50, count: 2, total_count: 2, total_pages: 1 } },
      )
    }
    if (path === "/zones" && method === "GET") {
      return success(
        res,
        [
          {
            id: ZONE_ID,
            name: "demo.com",
            status: "active",
            paused: false,
            type: "full",
            name_servers: ["a.ns.cloudflare.com", "b.ns.cloudflare.com"],
            account: { id: "acc123", name: "Mi Cuenta" },
            plan: { name: "Free Website" },
            created_on: "2025-01-01T00:00:00Z",
          },
        ],
        { result_info: { page: 1, per_page: 50, count: 1, total_count: 1, total_pages: 1 } },
      )
    }
    if (path === `/zones/${ZONE_ID}/dns_records` && method === "GET") {
      return success(res, state.dns, {
        result_info: { page: 1, per_page: 100, count: state.dns.length, total_count: state.dns.length, total_pages: 1 },
      })
    }
    if (path === `/zones/${ZONE_ID}/dns_records` && method === "POST") {
      const data = JSON.parse(body.toString("utf8"))
      const rec = { id: "rec_new", modified_on: "2026-01-02T00:00:00Z", proxied: false, ttl: 1, tags: [], ...data }
      state.dns.push(rec)
      return success(res, rec)
    }
    if (path === `/zones/${ZONE_ID}/dns_records/rec1` && method === "PATCH") {
      const data = JSON.parse(body.toString("utf8"))
      Object.assign(state.dns[0], data)
      return success(res, state.dns[0])
    }
    if (path === `/zones/${ZONE_ID}/dns_records/rec1` && method === "DELETE") {
      state.dns = state.dns.filter((r) => r.id !== "rec1")
      return success(res, { id: "rec1" })
    }
    if (path === "/accounts/acc123/workers/scripts/demo-worker" && method === "PUT") {
      const fd = await formDataFrom(req, body)
      state.workerMeta = JSON.parse(fd.get("metadata"))
      state.workerCode = await fd.get("worker.mjs").text()
      return success(res, { id: "demo-worker", etag: "etag1" })
    }
    if (path === "/accounts/acc123/workers/subdomain" && method === "GET") {
      return success(res, { subdomain: "midemo" })
    }
    if (path === "/accounts/acc123/workers/scripts/demo-worker/subdomain" && method === "POST") {
      return success(res, { enabled: true })
    }
    if (path === "/accounts/acc123/pages/projects/demo-site" && method === "GET") {
      if (!state.pagesProject) return cfError(res, 404, 8000007, "Project not found")
      return success(res, state.pagesProject)
    }
    if (path === "/accounts/acc123/pages/projects" && method === "POST") {
      const data = JSON.parse(body.toString("utf8"))
      state.pagesProject = {
        name: data.name,
        production_branch: data.production_branch,
        created_on: "2026-01-02T00:00:00Z",
      }
      return success(res, state.pagesProject)
    }
    if (path === "/accounts/acc123/pages/projects/demo-site/upload-token" && method === "GET") {
      return success(res, { jwt: "jwt_upload_123" })
    }
    if (path === "/pages/assets/check-missing" && method === "POST") {
      const data = JSON.parse(body.toString("utf8"))
      return success(res, data.hashes)
    }
    if (path === "/pages/assets/upload" && method === "POST") {
      const data = JSON.parse(body.toString("utf8"))
      state.pagesUploaded.push(...data)
      return success(res, { successful_key_count: data.length, unsuccessful_keys: [] })
    }
    if (path === "/pages/assets/upsert-hashes" && method === "POST") {
      return json(res, 200, { success: true, errors: [], messages: [] })
    }
    if (path === "/accounts/acc123/pages/projects/demo-site/deployments" && method === "POST") {
      const fd = await formDataFrom(req, body)
      state.pagesManifest = JSON.parse(fd.get("manifest"))
      state.pagesFormKeys = [...fd.keys()]
      const redirects = fd.get("_redirects")
      state.pagesRedirectsContent = redirects ? await redirects.text() : null
      return success(res, {
        id: "dep1",
        url: "https://abc123.demo-site.pages.dev",
        environment: "production",
        created_on: "2026-01-02T00:00:00Z",
        aliases: ["https://demo-site.pages.dev"],
        latest_stage: { name: "deploy" },
      })
    }
    if (path === "/accounts/acc123/workers/scripts" && method === "GET") {
      return success(res, [{ id: "demo-worker", tag: "v1", etag: "e1", modified_on: "2026-01-02T00:00:00Z" }])
    }
    if (path === "/accounts/acc123/pages/projects" && method === "GET") {
      return success(res, [
        {
          name: "demo-site",
          id: "proj1",
          subdomain: "demo-site",
          domains: ["demo-site.pages.dev"],
          production_branch: "main",
          created_on: "2026-01-02T00:00:00Z",
        },
      ])
    }
    cfError(res, 404, 7003, `No mock route for ${method} ${path}`)
  } catch (error) {
    console.error("MOCK ERROR", error)
    cfError(res, 500, 1, String(error?.stack || error))
  }
})

await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen))
const port = server.address().port
const base = `http://127.0.0.1:${port}`
const realFetch = globalThis.fetch
function mcpResponse(id, result, options = {}) {
  const payload = JSON.stringify({ jsonrpc: "2.0", id, result })
  if (options.sse) {
    return new Response(`event: message\ndata: ${payload}\n\n`, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })
  }
  return new Response(payload, { status: 200, headers: { "content-type": "application/json" } })
}

globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
  if (url === "https://mcp.cloudflare.com/token") {
    const params = new URLSearchParams(typeof init?.body === "string" ? init.body : "")
    state.mcpTokenCalls.push(Object.fromEntries(params.entries()))
    return Response.json({
      access_token: "fresh-mcp-access-token",
      refresh_token: "fresh-mcp-refresh-token",
      expires_in: 3600,
      scope: "user:read account:read offline_access",
      token_type: "bearer",
    })
  }
  if (url === "https://mcp.cloudflare.com/mcp") {
    const body = JSON.parse(init?.body || "{}")
    const headers = new Headers(init?.headers || {})
    const auth = headers.get("authorization")
    const args = body.params?.arguments || {}
    state.mcpCalls.push({ method: body.method, name: body.params?.name, args, auth })
    if (auth === "Bearer expired-access-token") {
      return new Response("Unauthorized", { status: 401 })
    }
    if (body.params?.name === "whoami") {
      return mcpResponse(body.id, {
        content: [{ type: "text", text: JSON.stringify({ id: "user:oauth-user-1", email: "oauth@example.com" }) }],
      })
    }
    if (body.params?.name === "execute") {
      const code = String(args.code || "")
      if (code.includes('"path":"/zones"')) {
        return mcpResponse(
          body.id,
          {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  success: true,
                  errors: [],
                  messages: [],
                  result: [
                    {
                      id: ZONE_ID,
                      name: "mcp-demo.com",
                      status: "active",
                      paused: false,
                      type: "full",
                      name_servers: ["a.ns.cloudflare.com"],
                      account: { id: "acc123", name: "Mi Cuenta" },
                      plan: { name: "Free" },
                      created_on: "2026-01-01T00:00:00Z",
                    },
                  ],
                  result_info: { page: 1, per_page: 50, total_pages: 1 },
                }),
              },
            ],
          },
          { sse: true },
        )
      }
      if (code.includes('"path":"/user/tokens/verify"')) {
        return mcpResponse(body.id, {
          isError: true,
          content: [{ type: "text", text: "Cloudflare API error: GET /user/tokens/verify returned HTTP 401" }],
        })
      }
      return mcpResponse(body.id, {
        content: [{ type: "text", text: JSON.stringify({ success: true, errors: [], messages: [], result: { ok: true, path: normalizedPathFromCode(code) } }) }],
      })
    }
  }
  if (url.startsWith("https://api.cloudflare.com")) {
    return realFetch(url.replace("https://api.cloudflare.com", base), init)
  }
  return realFetch(input, init)
}

function normalizedPathFromCode(code) {
  const match = code.match(/"path":"([^"]+)"/)
  return match ? match[1] : null
}

let failures = 0
function check(name, cond, extra) {
  if (cond) console.log(`PASS ${name}`)
  else {
    failures++
    console.log(`FAIL ${name}`, extra ?? "")
  }
}

try {
  // 1. Connect with explicit API Token
  const connected = await api.connectCloudflare({
    authType: "api_token",
    apiToken: "test-secret-token-1234567890",
    accountId: "acc123",
  })
  check("connect verified", connected.verified.valid === true && connected.verified.authType === "api_token")
  check("connect selected account", connected.selectedAccount?.id === "acc123", connected)
  check("masked token", connected.auth.credential.includes("…") && !JSON.stringify(connected).includes("test-secret-token-1234567890"))
  check("two accounts listed", connected.accounts.length === 2)
  const file = authMod.authFilePath()
  check("auth file exists", statSync(file).isFile())
  check("auth file mode 0600", (statSync(file).mode & 0o777) === 0o600, (statSync(file).mode & 0o777).toString(8))
  check("config dir mode 0700", (statSync(CFG).mode & 0o777) === 0o700, (statSync(CFG).mode & 0o777).toString(8))
  const parsed = JSON.parse(readFileSync(file, "utf8"))
  check("stored auth type + account", parsed.authType === "api_token" && parsed.accountId === "acc123")

  // 2. Status
  const status = await api.statusCloudflare({ verify: true })
  check("status connected+verified", status.connected && status.verification?.valid === true)
  check("status masked secret", !JSON.stringify(status).includes("test-secret-token-1234567890"))
  check("status selected account", status.selectedAccount?.id === "acc123" && status.accounts.length === 2)

  // 3. Global key connect path
  const savedApiToken = readFileSync(file, "utf8")
  const gk = await api.connectCloudflare({
    authType: "global_key",
    email: "dev@example.com",
    globalApiKey: "global-key-secret-abcdef",
    accountId: "acc123",
  })
  check("global key verified", gk.verified.valid === true && gk.verified.authType === "global_key")
  check("global key masked", !JSON.stringify(gk).includes("global-key-secret-abcdef"))
  writeFileSync(file, savedApiToken, { mode: 0o600 })

  // 4. Zones + DNS CRUD
  const zones = await api.listZones({ name: "demo.com" })
  check("zones list", zones.zones.length === 1 && zones.zones[0].id === ZONE_ID)
  const listed = await api.listDnsRecords({ zone: "demo.com" })
  check("dns list by zone name", listed.zoneId === ZONE_ID && listed.records.length === 1)
  const created = await api.createDnsRecord({
    zone: "demo.com",
    record: { type: "cname", name: "blog.demo.com", content: "example.com", proxied: true },
  })
  check("dns create", created.record.id === "rec_new" && created.record.type === "CNAME" && created.record.proxied === true, created)
  const updated = await api.updateDnsRecord({
    zone: "demo.com",
    recordId: "rec1",
    patch: { content: "192.0.2.20", proxied: false },
  })
  check("dns update", updated.record.content === "192.0.2.20" && updated.record.proxied === false)
  const deleted = await api.deleteDnsRecord({ zone: ZONE_ID, recordId: "rec1" })
  check("dns delete", deleted.deleted === true)

  // 5. Raw API + account substitution
  const raw = await api.rawApiRequest({ method: "GET", path: "/accounts/{account_id}/workers/scripts" })
  check("raw api account substitution", raw.result?.[0]?.id === "demo-worker", raw)
  const rawPost = await api.rawApiRequest({
    method: "POST",
    path: `/zones/${ZONE_ID}/dns_records`,
    body: { type: "A", name: "raw.demo.com", content: "192.0.2.30" },
  })
  check("raw api POST", rawPost.success === true && rawPost.result.id === "rec_new")

  // 6. Workers deploy (esbuild bundle + metadata + upload + subdomain)
  const wres = await deploy.deployWorker({ projectDir: workerProj, envVars: { EXTRA: "1" } })
  check("worker deploy url", wres.url === "https://demo-worker.midemo.workers.dev", wres)
  check("worker bundled esbuild", wres.bundled === true && state.workerCode?.includes("Hola desde Worker"), state.workerCode?.slice(0, 200))
  check("worker metadata main", state.workerMeta?.main_module === "worker.mjs")
  check(
    "worker vars merged",
    state.workerMeta?.bindings?.some((b) => b.type === "plain_text" && b.name === "GREETING" && b.text === "hola") &&
      state.workerMeta.bindings.some((b) => b.name === "EXTRA" && b.text === "1"),
    state.workerMeta,
  )

  // 7. Pages deploy (create project, hash, check-missing, upload, upsert, deployment multipart)
  const pres = await deploy.deployPages({ projectDir: siteProj, branch: "main", build: true })
  check("pages project created", pres.projectCreated === true)
  check("pages build command executed", pres.build?.exitCode === 0 && pres.build?.command === "npm run build", pres.build)
  check("pages deployment url", pres.deployment.url === "https://abc123.demo-site.pages.dev", pres)
  check(
    "pages manifest keys start with /",
    Object.keys(state.pagesManifest).every((k) => k.startsWith("/")) && Object.keys(state.pagesManifest).length === 3,
    state.pagesManifest,
  )
  check("pages manifest hashes 32 hex", Object.values(state.pagesManifest).every((h) => /^[0-9a-f]{32}$/.test(h)), state.pagesManifest)
  check(
    "pages uploads base64 with metadata",
    state.pagesUploaded.length === 3 &&
      state.pagesUploaded.every((x) => x.base64 === true && typeof x.value === "string" && x.metadata?.contentType && x.key),
    state.pagesUploaded.map((x) => ({ k: x.key, ct: x.metadata?.contentType })),
  )
  check("pages manifest hash matches upload", state.pagesUploaded.some((x) => x.key === state.pagesManifest["/index.html"]), state.pagesManifest)
  check(
    "pages special _redirects file part",
    state.pagesRedirectsContent === "/old /new 301\n" && state.pagesFormKeys.includes("_redirects"),
    { keys: state.pagesFormKeys, content: state.pagesRedirectsContent },
  )
  check("pages branch sent", state.pagesFormKeys.includes("branch"))

  // 8. Detection
  const detect = deploy.detectDeployTarget(workerProj)
  check("detect worker", detect.type === "workers" && detect.worker.entry === "src/index.ts" && detect.worker.name === "demo-worker")
  const detectSite = deploy.detectDeployTarget(siteProj)
  check("detect pages", detectSite.type === "pages" && detectSite.pages.outputDir === "dist" && detectSite.pages.name === "demo-site")

  // 9. Guard rails
  let rawErr = null
  try {
    await api.rawApiRequest({ method: "TRACE", path: "/zones" })
  } catch (e) {
    rawErr = e
  }
  check("raw api rejects TRACE", rawErr && /Método HTTP no permitido/.test(rawErr.message))
  let pathErr = null
  try {
    await api.rawApiRequest({ method: "GET", path: "/../user" })
  } catch (e) {
    pathErr = e
  }
  check("raw api rejects traversal", Boolean(pathErr))
  let hostErr = null
  try {
    await api.rawApiRequest({ method: "GET", path: "https://evil.example/client/v4/user" })
  } catch (e) {
    hostErr = e
  }
  check("raw api rejects foreign host", hostErr && /api\.cloudflare\.com/.test(hostErr.message))

  // 10. Native integration form (token template URL opens Cloudflare with permissions prefilled)
  const tpl = new URL(integration.CLOUDFLARE_TOKEN_TEMPLATE_URL)
  const perms = JSON.parse(tpl.searchParams.get("permissionGroupKeys") || "[]")
  check(
    "token template url",
    tpl.hostname === "dash.cloudflare.com" &&
      tpl.pathname === "/profile/api-tokens" &&
      tpl.searchParams.get("accountId") === "*" &&
      tpl.searchParams.get("zoneId") === "all" &&
      perms.some((p) => p.key === "workers_scripts" && p.type === "edit") &&
      perms.some((p) => p.key === "page" && p.type === "edit") &&
      perms.some((p) => p.key === "zone" && p.type === "read") &&
      perms.some((p) => p.key === "dns" && p.type === "edit") &&
      perms.some((p) => p.key === "account_settings" && p.type === "read"),
    perms,
  )
  const external = integration.CLOUDFLARE_AUTH_FORM.find((f) => f.type === "external")
  check(
    "integration external button",
    Boolean(external && external.url === integration.CLOUDFLARE_TOKEN_TEMPLATE_URL && external.key && external.title),
    external,
  )

  // 11. Cloudflare MCP registration + OAuth sync/refresh + execute routing
  let registeredMcp = null
  await mcp.registerCloudflareMcp({
    mcp: {
      transform: async (callback) =>
        callback({
          get: () => undefined,
          set: (name, config) => {
            registeredMcp = { name, config }
          },
        }),
    },
  })
  check(
    "mcp server registration config",
    registeredMcp?.name === "cloudflare-api" &&
      registeredMcp.config?.type === "remote" &&
      registeredMcp.config?.url === "https://mcp.cloudflare.com/mcp" &&
      registeredMcp.config?.codemode === true,
    registeredMcp,
  )
  check("mcp integration id", mcp.MCP_INTEGRATION_ID === "mcp_857f08ea49cdfaf2", mcp.MCP_INTEGRATION_ID)

  // Simulate syncing an active MCP OAuth credential from OpenCode.
  const oauthSynced = await mcp.syncMcpOAuthFromOpenCode(
    {
      integration: {
        connection: {
          active: async () => ({ type: "credential", id: "cred_oauth_1", method: "oauth", label: "cloudflare-api" }),
          resolve: async () => ({
            type: "oauth",
            methodID: mcp.MCP_INTEGRATION_ID,
            access: "expired-access-token",
            refresh: "initial-refresh-token",
            expires: Date.now() - 60_000,
            metadata: {
              scope: "user:read account:read offline_access",
              issuer: "https://mcp.cloudflare.com",
              client: { client_id: "https://opencode.ai/oauth/opencode/client.json" },
            },
          }),
        },
      },
    },
    { onEmpty: "keep" },
  )
  check("mcp oauth synced to auth.json", oauthSynced.status === "synced" && authMod.loadStoredAuth().authType === "oauth", oauthSynced)
  check(
    "mcp oauth auth masked",
    !JSON.stringify(authMod.publicAuthInfo(authMod.loadStoredAuth())).includes("expired-access-token"),
  )

  // OAuth expired token triggers refresh via mcp.cloudflare.com/token and executes via MCP (SSE response).
  const mcpZones = await api.listZones({ name: "mcp-demo.com" })
  check("mcp oauth zones via execute", mcpZones.zones.length === 1 && mcpZones.zones[0].name === "mcp-demo.com", mcpZones)
  const savedOAuth = authMod.loadStoredAuth()
  check(
    "mcp oauth token refreshed and persisted",
    savedOAuth.oauthAccessToken === "fresh-mcp-access-token" &&
      savedOAuth.oauthRefreshToken === "fresh-mcp-refresh-token" &&
      savedOAuth.oauthExpiresAt > Date.now(),
    state.mcpTokenCalls,
  )
  const executeCall = state.mcpCalls.findLast((call) => call.name === "execute")
  check(
    "mcp execute request shape",
    executeCall &&
      executeCall.auth === "Bearer fresh-mcp-access-token" &&
      executeCall.args.truncate === false &&
      executeCall.args.code.includes('"path":"/zones"'),
    executeCall,
  )

  // Verify OAuth does NOT call /user/tokens/verify; uses whoami.
  const oauthVerify = await api.verifyAuth(savedOAuth)
  check(
    "mcp oauth verify uses whoami",
    oauthVerify.valid === true &&
      oauthVerify.authType === "oauth" &&
      oauthVerify.email === "oauth@example.com" &&
      state.mcpCalls.some((call) => call.name === "whoami"),
    oauthVerify,
  )

  // FormData serialization for Workers/Pages deployments through MCP execute.
  const fd = new FormData()
  fd.append("metadata", JSON.stringify({ main_module: "worker.mjs" }))
  fd.append("worker.mjs", new Blob(["export default {}"], { type: "application/javascript+module" }), "worker.mjs")
  const mcpForm = await mcp.executeViaMcp(savedOAuth, {
    method: "PUT",
    path: "/accounts/acc123/workers/scripts/demo-worker",
    formData: fd,
  })
  const formCall = state.mcpCalls.findLast((call) => call.name === "execute")
  check(
    "mcp execute formdata serialized",
    mcpForm?.success === true &&
      formCall.args.code.includes('"formParts"') &&
      formCall.args.code.includes('"filename":"worker.mjs"') &&
      formCall.args.code.includes(Buffer.from("export default {}").toString("base64")),
    mcpForm,
  )

  // 401 from MCP triggers refresh + retry with updated token.
  const retryAuth = { ...savedOAuth, oauthExpiresAt: Date.now() + 60 * 60 * 1000, oauthAccessToken: "expired-access-token" }
  state.mcpCalls = []
  const retried = await mcp.executeViaMcp(retryAuth, { method: "GET", path: "/accounts" })
  check(
    "mcp 401 refresh retry",
    retried?.success === true &&
      state.mcpCalls.length >= 2 &&
      state.mcpCalls[0].auth === "Bearer expired-access-token" &&
      state.mcpCalls.at(-1).auth === "Bearer fresh-mcp-access-token",
    state.mcpCalls.map((c) => ({ name: c.name, auth: c.auth })),
  )
} finally {
  globalThis.fetch = realFetch
  server.close()
  rmSync(TMP, { recursive: true, force: true })
}

if (failures) {
  console.error(`\n${failures} FAILURES`)
  process.exit(1)
}
console.log(`\nALL TESTS PASSED (${log.length} mock requests)`)
