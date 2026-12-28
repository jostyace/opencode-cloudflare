import { createHash } from "node:crypto"
import { deleteStoredAuth, loadStoredAuth, resolveAuth, saveStoredAuth } from "./auth.mjs"

export const MCP_SERVER_NAME = "cloudflare-api"
export const MCP_SERVER_URL = "https://mcp.cloudflare.com/mcp"
export const MCP_AUTHORIZATION_ENDPOINT = "https://mcp.cloudflare.com/authorize"
export const MCP_TOKEN_ENDPOINT = "https://mcp.cloudflare.com/token"
export const MCP_CLIENT_ID = "https://opencode.ai/oauth/opencode/client.json"
export const MCP_REFRESH_MARGIN_MS = 30_000

export function mcpIntegrationId(name = MCP_SERVER_NAME, url = MCP_SERVER_URL) {
  const suffix = "mcp_" + createHash("sha1").update(`${name}\u0000${url}`).digest("hex").slice(0, 16)
  return suffix
}

export const MCP_INTEGRATION_ID = mcpIntegrationId()

export class McpToolError extends Error {
  constructor(message, details = {}) {
    super(message)
    this.name = "McpToolError"
    this.status = details.status
    this.code = details.code
    this.result = details.result
    this.method = details.method
    this.path = details.path
  }
}

function safeLoadStoredAuth() {
  try {
    return loadStoredAuth()
  } catch {
    return null
  }
}

export async function registerCloudflareMcp(ctx) {
  if (!ctx?.mcp?.transform) return false
  await ctx.mcp.transform((editor) => {
    const existing = editor.get?.(MCP_SERVER_NAME)
    if (existing && !(existing.type === "remote" && existing.url === MCP_SERVER_URL)) return
    if (existing?.type === "remote" && existing.url === MCP_SERVER_URL) {
      editor.set(MCP_SERVER_NAME, { ...existing, codemode: existing.codemode ?? true })
      return
    }
    editor.set(MCP_SERVER_NAME, {
      type: "remote",
      url: MCP_SERVER_URL,
      codemode: true,
    })
  })
  return true
}

export async function getMcpServerInfo(ctx) {
  if (!ctx?.mcp?.list) return null
  try {
    const raw = await ctx.mcp.list()
    const servers = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []
    return (
      servers.find((server) => server.name === MCP_SERVER_NAME) ||
      servers.find((server) => server.integrationID === MCP_INTEGRATION_ID) ||
      null
    )
  } catch {
    return null
  }
}

export async function getMcpActiveConnection(ctx) {
  if (!ctx?.integration?.connection?.active) return null
  try {
    return (await ctx.integration.connection.active(MCP_INTEGRATION_ID)) || null
  } catch {
    return null
  }
}

export async function hasActiveMcpConnection(ctx) {
  const active = await getMcpActiveConnection(ctx)
  return Boolean(active && active.type === "credential")
}

function credentialToOAuthAuth(credential, connection, existing) {
  if (!credential || credential.type !== "oauth" || !credential.access) return null
  const metadata = credential.metadata && typeof credential.metadata === "object" ? credential.metadata : {}
  const clientId =
    (metadata.client && typeof metadata.client === "object" && metadata.client.client_id) || MCP_CLIENT_ID
  const sameCredential = existing?.authType === "oauth" && existing.oauthCredentialId === connection.id
  // If our cached token was refreshed more recently than the OpenCode credential, keep it.
  if (
    sameCredential &&
    existing.oauthAccessToken &&
    existing.oauthExpiresAt &&
    credential.expires &&
    existing.oauthExpiresAt > credential.expires &&
    existing.oauthAccessToken !== credential.access
  ) {
    return null
  }
  return {
    authType: "oauth",
    oauthAccessToken: String(credential.access),
    oauthRefreshToken: String(credential.refresh || (sameCredential ? existing.oauthRefreshToken || "" : "")),
    oauthExpiresAt: Number(credential.expires || 0),
    oauthTokenEndpoint: MCP_TOKEN_ENDPOINT,
    oauthClientId: String(clientId),
    oauthScope: metadata.scope || (sameCredential ? existing.oauthScope : undefined),
    oauthIssuer: metadata.issuer || undefined,
    oauthServerUrl: metadata.serverUrl || MCP_SERVER_URL,
    oauthIntegrationId: MCP_INTEGRATION_ID,
    oauthCredentialId: connection.id,
    accountId: sameCredential ? existing.accountId : undefined,
    accountName: sameCredential ? existing.accountName : undefined,
    oauthEmail: sameCredential ? existing.oauthEmail : undefined,
  }
}

/**
 * Copies the active Cloudflare MCP OAuth credential from OpenCode's credential store into
 * our global auth.json, so the plugin tools and CLI can route requests through the MCP server.
 */
export async function syncMcpOAuthFromOpenCode(ctx, { onEmpty = "keep" } = {}) {
  const existing = safeLoadStoredAuth()
  if (!ctx?.integration?.connection?.active) return { status: "unsupported" }
  const active = await getMcpActiveConnection(ctx)
  if (!active) {
    if (onEmpty === "delete" && existing?.authType === "oauth") deleteStoredAuth()
    return { status: "empty" }
  }
  if (active.type !== "credential") return { status: "unsupported", connection: active }
  let credential
  try {
    credential = await ctx.integration.connection.resolve(active)
  } catch (error) {
    console.warn(`[cloudflare] no se pudo resolver la credencial MCP de OpenCode: ${error?.message || error}`)
    return { status: "error", connection: active, error }
  }
  const auth = credentialToOAuthAuth(credential, active, existing)
  if (!auth) {
    if (existing?.authType === "oauth" && existing.oauthCredentialId === active.id) {
      return { status: "kept", connection: active, auth: existing }
    }
    return { status: "invalid", connection: active }
  }
  try {
    const saved = saveStoredAuth(auth)
    return { status: "synced", connection: active, auth: saved }
  } catch (error) {
    console.warn(`[cloudflare] no se pudo guardar la credencial MCP en auth.json: ${error?.message || error}`)
    return { status: "error", connection: active, error }
  }
}

/**
 * Keeps auth.json in sync when the user connects, switches or disconnects Cloudflare MCP OAuth
 * from OpenCode's Integrations UI or via `opencode auth`.
 */
export function watchMcpCredentials(ctx) {
  const controller = new AbortController()
  const task = (async () => {
    try {
      const events = ctx.event.subscribe({
        types: ["credential.updated", "credential.switched"],
        signal: controller.signal,
      })
      for await (const event of events) {
        if (controller.signal.aborted) return
        if (event.type === "server.connected") {
          await syncMcpOAuthFromOpenCode(ctx, { onEmpty: "keep" })
          continue
        }
        if (event.type !== "credential.updated" && event.type !== "credential.switched") continue
        if (event.data?.integrationID !== MCP_INTEGRATION_ID) continue
        const result = await syncMcpOAuthFromOpenCode(ctx, {
          onEmpty: event.type === "credential.updated" ? "delete" : "keep",
        })
        if (result.status === "invalid") {
          console.warn("[cloudflare] la credencial OAuth de Cloudflare MCP está incompleta; se ignora.")
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        console.warn(`[cloudflare] no se pudo observar credenciales MCP de OpenCode: ${error?.message || error}`)
      }
    }
  })()
  return () => {
    controller.abort()
    void task.catch(() => {})
  }
}

export function oauthExpiresAt(auth) {
  return Number(auth?.oauthExpiresAt || 0)
}

export function isOAuthAuth(auth) {
  return Boolean(auth && auth.authType === "oauth")
}

export function oauthNeedsRefresh(auth, now = Date.now()) {
  if (!isOAuthAuth(auth)) return false
  const expires = oauthExpiresAt(auth)
  return Boolean(expires && expires <= now + MCP_REFRESH_MARGIN_MS)
}

export async function refreshOAuthAuth(auth) {
  if (!isOAuthAuth(auth)) throw new McpToolError("La autenticación actual no es OAuth de Cloudflare MCP.")
  if (!auth.oauthRefreshToken) {
    throw new McpToolError(
      "La sesión OAuth de Cloudflare MCP expiró y no hay refresh token. Vuelve a conectar Cloudflare MCP desde Conectar/Integraciones.",
    )
  }
  const endpoint = auth.oauthTokenEndpoint || MCP_TOKEN_ENDPOINT
  const clientId = auth.oauthClientId || MCP_CLIENT_ID
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: auth.oauthRefreshToken,
    client_id: clientId,
  })
  let response
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: params.toString(),
    })
  } catch (error) {
    throw new McpToolError(`No se pudo renovar la sesión OAuth de Cloudflare MCP: ${error?.message || error}`)
  }
  const text = await response.text()
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!response.ok || !parsed?.access_token) {
    const detail = parsed?.error_description || parsed?.error || (text ? text.slice(0, 300) : response.statusText)
    throw new McpToolError(
      `No se pudo renovar la sesión OAuth de Cloudflare MCP (HTTP ${response.status}): ${detail || "error desconocido"}. Vuelve a conectar Cloudflare MCP desde Conectar/Integraciones.`,
      { status: response.status },
    )
  }
  const expiresAt =
    parsed.expires_in && Number.isFinite(Number(parsed.expires_in))
      ? Date.now() + Number(parsed.expires_in) * 1000
      : 0
  const saved = saveStoredAuth({
    ...auth,
    authType: "oauth",
    oauthAccessToken: String(parsed.access_token),
    oauthRefreshToken: String(parsed.refresh_token || auth.oauthRefreshToken),
    oauthExpiresAt: expiresAt,
    oauthScope: parsed.scope || auth.oauthScope,
  })
  return saved
}

export async function ensureFreshOAuthAuth(auth) {
  if (!isOAuthAuth(auth)) return auth
  if (oauthNeedsRefresh(auth)) return await refreshOAuthAuth(auth)
  return auth
}

function parseSseJson(text) {
  const events = []
  let current = []
  const flush = () => {
    if (!current.length) return
    const joined = current.join("\n").trim()
    current = []
    if (!joined) return
    try {
      events.push(JSON.parse(joined))
    } catch {}
  }
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("data:")) current.push(line.slice(5).trimStart())
    else if (line.trim() === "") flush()
  }
  flush()
  return events
}

async function postMcpJsonRpc(auth, body) {
  const headers = {
    Authorization: `Bearer ${auth.oauthAccessToken}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  }
  let response
  try {
    response = await fetch(auth.oauthServerUrl || MCP_SERVER_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    })
  } catch (error) {
    throw new McpToolError(`No se pudo conectar con Cloudflare MCP: ${error?.message || error}`)
  }
  const text = await response.text()
  const contentType = response.headers.get("content-type") || ""
  let payload = null
  if (contentType.includes("text/event-stream")) {
    const events = parseSseJson(text)
    payload = events.find((event) => event && (event.result !== undefined || event.error !== undefined)) || events[0] || null
  } else if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }
  return { response, text, payload }
}

export async function callMcpTool(authInput, name, args = {}, options = {}) {
  if (!isOAuthAuth(authInput)) {
    throw new McpToolError("No hay una sesión OAuth de Cloudflare MCP conectada.")
  }
  let auth = await ensureFreshOAuthAuth(authInput)
  const body = {
    jsonrpc: "2.0",
    id: options.id || 1,
    method: "tools/call",
    params: { name, arguments: args },
  }
  let { response, text, payload } = await postMcpJsonRpc(auth, body)
  if (response.status === 401 && auth.oauthRefreshToken && !options.retried) {
    auth = await refreshOAuthAuth(auth)
    return await callMcpTool(auth, name, args, { ...options, retried: true })
  }
  if (!response.ok) {
    const detail =
      payload?.error?.message || payload?.error_description || (text ? text.slice(0, 400) : response.statusText)
    throw new McpToolError(`Cloudflare MCP ${name} falló (HTTP ${response.status}): ${detail || "error desconocido"}`, {
      status: response.status,
    })
  }
  if (payload?.error) {
    throw new McpToolError(`Cloudflare MCP ${name} falló: ${payload.error.message || JSON.stringify(payload.error)}`)
  }
  return payload?.result || {}
}

export function toolText(result) {
  if (!result) return ""
  if (Array.isArray(result.content)) {
    return result.content
      .filter((item) => item && item.type === "text" && typeof item.text === "string")
      .map((item) => item.text)
      .join("\n")
      .trim()
  }
  return typeof result === "string" ? result : ""
}

export function parseToolResult(result) {
  if (!result) return null
  if (result.structuredContent !== undefined) return result.structuredContent
  const text = toolText(result)
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export function mcpToolFailure(result, name = "execute") {
  const text = toolText(result)
  const statusMatch = text.match(/HTTP\s+(\d{3})/i)
  const status = statusMatch ? Number(statusMatch[1]) : undefined
  return new McpToolError(
    `Cloudflare MCP ${name} falló${status ? ` (HTTP ${status})` : ""}: ${text || "error desconocido"}`,
    { status },
  )
}

export async function mcpWhoami(authInput) {
  const auth = await ensureFreshOAuthAuth(authInput)
  const result = await callMcpTool(auth, "whoami", {})
  if (result?.isError) throw mcpToolFailure(result, "whoami")
  const parsed = parseToolResult(result)
  return parsed && typeof parsed === "object" ? parsed : { raw: parsed }
}

export async function serializeFormData(formData) {
  const parts = []
  for (const [key, value] of formData.entries()) {
    if (typeof value === "string") {
      parts.push({ key, value })
      continue
    }
    if (value && typeof value === "object" && typeof value.arrayBuffer === "function") {
      const bytes = Buffer.from(await value.arrayBuffer())
      parts.push({
        key,
        value: bytes.toString("base64"),
        base64: true,
        filename: typeof value.name === "string" && value.name ? value.name : undefined,
        contentType: value.type || "application/octet-stream",
      })
      continue
    }
    parts.push({ key, value: String(value) })
  }
  return parts
}

export function normalizeMcpRequestPath(path, query) {
  let normalized = String(path || "").trim()
  let mergedQuery = query && typeof query === "object" ? { ...query } : undefined
  if (/^https?:\/\//i.test(normalized)) {
    const url = new URL(normalized)
    if (url.hostname !== "api.cloudflare.com") throw new McpToolError("Solo se permiten URLs de https://api.cloudflare.com/client/v4/...")
    normalized = url.pathname.replace(/^\/client\/v4/, "")
    if (url.search) {
      for (const [key, value] of url.searchParams.entries()) {
        mergedQuery = { ...(mergedQuery || {}), [key]: mergedQuery?.[key] === undefined ? value : mergedQuery[key] }
      }
    }
  }
  if (normalized.startsWith("/client/v4")) normalized = normalized.slice("/client/v4".length)
  if (!normalized.startsWith("/")) normalized = `/${normalized}`
  return { path: normalized, query: mergedQuery }
}

export function buildExecuteCode({ method = "GET", path, query, body, formParts, headers }) {
  const cleanQuery = {}
  if (query && typeof query === "object") {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue
      cleanQuery[key] = value
    }
  }
  const payload = {
    method: String(method || "GET").toUpperCase(),
    path,
    query: Object.keys(cleanQuery).length ? cleanQuery : undefined,
    body,
    formParts: formParts || undefined,
    headers: headers && Object.keys(headers).length ? headers : undefined,
  }
  const literal = JSON.stringify(payload)
  return `async () => {
  const p = ${literal};
  let body = p.body;
  if (p.formParts) {
    const form = new FormData();
    for (const part of p.formParts) {
      if (part.base64) {
        const bin = atob(part.value);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const blob = new Blob([bytes], { type: part.contentType || "application/octet-stream" });
        if (part.filename) form.append(part.key, blob, part.filename);
        else form.append(part.key, blob);
      } else {
        form.append(part.key, part.value);
      }
    }
    body = form;
  }
  const request = { method: p.method, path: p.path };
  if (p.query) request.query = p.query;
  if (p.headers) request.headers = p.headers;
  if (body !== undefined) request.body = body;
  return await cloudflare.request(request);
}`
}

export async function executeViaMcp(authInput, request = {}) {
  const auth = await ensureFreshOAuthAuth(authInput)
  const normalized = normalizeMcpRequestPath(request.path, request.query)
  const formParts = request.formData ? await serializeFormData(request.formData) : undefined
  const code = buildExecuteCode({
    method: request.method,
    path: normalized.path,
    query: normalized.query,
    body: request.body,
    formParts,
    headers: request.headers,
  })
  const args = { code, truncate: false }
  if (request.accountId) args.account_id = request.accountId
  const result = await callMcpTool(auth, "execute", args)
  if (result?.isError) throw mcpToolFailure(result, "execute")
  return parseToolResult(result)
}

export function oauthAuthForStorage(input) {
  return saveStoredAuth({ ...input, authType: "oauth" })
}
