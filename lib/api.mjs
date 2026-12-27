import {
  authHeaders,
  deleteStoredAuth,
  loadStoredAuth,
  maskSecret,
  publicAuthInfo,
  resolveAuth,
  saveStoredAuth,
} from "./auth.mjs"
import { McpToolError, executeViaMcp, mcpWhoami } from "./mcp.mjs"

export const API_BASE = "https://api.cloudflare.com/client/v4"

export class CloudflareError extends Error {
  constructor(message, details = {}) {
    super(message)
    this.name = "CloudflareError"
    this.status = details.status
    this.code = details.code
    this.errors = details.errors
    this.result = details.result
    this.method = details.method
    this.path = details.path
  }
}

function buildUrl(path, query) {
  let url
  if (/^https?:\/\//i.test(path)) {
    url = new URL(path)
  } else {
    const normalized = path.startsWith("/") ? path : `/${path}`
    url = new URL(`${API_BASE}${normalized}`)
  }
  if (query && typeof query === "object") {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue
      if (Array.isArray(value)) {
        for (const item of value) url.searchParams.append(key, String(item))
      } else {
        url.searchParams.set(key, String(value))
      }
    }
  }
  return url.toString()
}

function formatCfErrors(errors) {
  if (!Array.isArray(errors) || !errors.length) return ""
  return errors
    .map((err) => {
      const code = err?.code !== undefined ? ` [${err.code}]` : ""
      return `${err?.message || "Error de Cloudflare"}${code}`
    })
    .join("; ")
}

export async function cfRequest(path, options = {}) {
  const { method = "GET", query, body, formData, headers = {}, auth, authHeaders: customAuthHeaders, signal } = options
  const runtimeAuth = resolveAuth()
  const resolvedAuth = auth === null ? null : auth || runtimeAuth
  if (auth !== null && !resolvedAuth) {
    throw new CloudflareError(
      'No hay una cuenta de Cloudflare conectada. Conéctate desde Conectar/Integraciones (Cloudflare API MCP OAuth o Cloudflare) o ejecuta "opencode-cloudflare conectar".',
    )
  }
  const oauthAuth =
    resolvedAuth?.authType === "oauth"
      ? resolvedAuth
      : auth === null && runtimeAuth?.authType === "oauth"
        ? runtimeAuth
        : null
  if (oauthAuth) {
    const mcpHeaders = {}
    if (customAuthHeaders) Object.assign(mcpHeaders, customAuthHeaders)
    Object.assign(mcpHeaders, headers)
    try {
      const result = await executeViaMcp(oauthAuth, {
        method,
        path,
        query,
        body: formData !== undefined ? undefined : body,
        formData,
        headers: mcpHeaders,
        signal,
      })
      if (result === undefined || result === null) return {}
      if (typeof result === "string") {
        try {
          return JSON.parse(result)
        } catch {
          return { success: true, result, errors: [], messages: [] }
        }
      }
      return result
    } catch (error) {
      if (error instanceof McpToolError) {
        throw new CloudflareError(
          `Cloudflare API ${method.toUpperCase()} ${path} falló vía MCP${error.status ? ` (HTTP ${error.status})` : ""}: ${error.message}`,
          { status: error.status, code: error.code, result: error.result, method: method.toUpperCase(), path },
        )
      }
      throw error
    }
  }
  const finalHeaders = {}
  if (resolvedAuth) Object.assign(finalHeaders, authHeaders(resolvedAuth))
  if (customAuthHeaders) Object.assign(finalHeaders, customAuthHeaders)
  Object.assign(finalHeaders, headers)
  let requestBody
  if (formData !== undefined) {
    requestBody = formData
  } else if (body !== undefined) {
    if (!finalHeaders["Content-Type"] && !finalHeaders["content-type"]) {
      finalHeaders["Content-Type"] = "application/json"
    }
    requestBody = typeof body === "string" ? body : JSON.stringify(body)
  }
  const url = buildUrl(path, query)
  let response
  try {
    response = await fetch(url, {
      method: method.toUpperCase(),
      headers: finalHeaders,
      body: requestBody,
      signal,
    })
  } catch (error) {
    throw new CloudflareError(`No se pudo conectar con la API de Cloudflare (${method.toUpperCase()} ${path}): ${error?.message || error}`, {
      method: method.toUpperCase(),
      path,
    })
  }
  const text = await response.text()
  let parsed
  try {
    parsed = text ? JSON.parse(text) : {}
  } catch {
    parsed = null
  }
  const ok = response.ok && (!parsed || parsed.success !== false)
  if (!ok) {
    const errors = parsed?.errors
    const detail = formatCfErrors(errors) || (text ? text.slice(0, 400) : response.statusText)
    const err = new CloudflareError(
      `Cloudflare API ${method.toUpperCase()} ${path} falló (HTTP ${response.status}): ${detail || "Error desconocido"}`,
      { status: response.status, errors, result: parsed?.result, method: method.toUpperCase(), path },
    )
    throw err
  }
  if (parsed === null) {
    throw new CloudflareError(`Cloudflare API ${method.toUpperCase()} ${path} devolvió una respuesta no JSON (HTTP ${response.status}).`, {
      status: response.status,
      method: method.toUpperCase(),
      path,
    })
  }
  return parsed
}

export async function cfPaginate(path, query = {}, auth) {
  const perPage = Number(query.per_page || query.perPage || 50)
  const firstQuery = { ...query, page: 1, per_page: perPage }
  delete firstQuery.perPage
  const first = await cfRequest(path, { auth, query: firstQuery })
  let result = Array.isArray(first.result) ? [...first.result] : first.result
  let resultInfo = first.result_info
  const totalPages = Number(resultInfo?.total_pages || 1)
  const maxPages = Math.min(totalPages, 20)
  for (let page = 2; page <= maxPages; page++) {
    const next = await cfRequest(path, { auth, query: { ...firstQuery, page } })
    if (Array.isArray(next.result)) result = result.concat(next.result)
    resultInfo = next.result_info || resultInfo
  }
  return { result, result_info: resultInfo }
}

export async function verifyAuth(auth) {
  const active = auth || resolveAuth()
  if (!active) throw new CloudflareError("No hay una cuenta de Cloudflare conectada.")
  if (active.authType === "api_token") {
    const json = await cfRequest("/user/tokens/verify", { auth: active })
    const status = json.result?.status
    if (status && status !== "active") {
      throw new CloudflareError(`El API Token no está activo (estado: ${status}).`)
    }
    return {
      valid: true,
      authType: "api_token",
      status: status || "active",
      expiresOn: json.result?.expires_on || null,
      id: json.result?.id || null,
    }
  }
  if (active.authType === "oauth") {
    const who = await mcpWhoami(active)
    return {
      valid: true,
      authType: "oauth",
      status: "active",
      email: who.email || active.oauthEmail || null,
      id: who.id || null,
      profile: who,
    }
  }
  const json = await cfRequest("/user", { auth: active })
  return {
    valid: true,
    authType: "global_key",
    status: "active",
    email: json.result?.email || active.email,
    id: json.result?.id || null,
  }
}

export async function listAccounts(auth) {
  const { result } = await cfPaginate("/accounts", { per_page: 50 }, auth)
  return (Array.isArray(result) ? result : []).map((account) => ({
    id: account.id,
    name: account.name,
    type: account.type,
    createdOn: account.created_on,
  }))
}

export async function resolveAccountId(explicitAccountId, auth) {
  if (explicitAccountId) return explicitAccountId
  const active = auth || resolveAuth()
  if (!active) throw new CloudflareError("No hay una cuenta de Cloudflare conectada.")
  if (active.accountId) return active.accountId
  const accounts = await listAccounts(active)
  if (accounts.length === 1) return accounts[0].id
  if (accounts.length === 0) {
    throw new CloudflareError("La cuenta de Cloudflare no tiene cuentas accesibles. Verifica los permisos del token.")
  }
  const lines = accounts.map((a) => `- ${a.name} (${a.id})`).join("\n")
  throw new CloudflareError(
    `Hay varias cuentas de Cloudflare y ninguna está seleccionada. Ejecuta "opencode-cloudflare configurar" o usa cloudflare_account_select. Cuentas:\n${lines}`,
  )
}

export async function connectCloudflare(input) {
  const authType = input.authType === "global_key" ? "global_key" : "api_token"
  const draft =
    authType === "api_token"
      ? {
          authType,
          apiToken: String(input.token || input.apiToken || "").trim(),
          source: "stored",
        }
      : {
          authType,
          email: String(input.email || "").trim(),
          globalApiKey: String(input.globalApiKey || input.global_key || "").trim(),
          source: "stored",
        }
  if (authType === "api_token" && !draft.apiToken) throw new CloudflareError("Falta el API Token de Cloudflare.")
  if (authType === "global_key" && (!draft.email || !draft.globalApiKey)) {
    throw new CloudflareError("Faltan el email y la Global API Key de Cloudflare.")
  }
  const verified = await verifyAuth(draft)
  const warnings = []
  let accounts = []
  try {
    accounts = await listAccounts(draft)
  } catch (error) {
    warnings.push(`No se pudieron listar las cuentas automáticamente: ${error?.message || error}`)
  }
  const wantedAccountId = input.accountId || input.account_id || ""
  let selected = null
  if (wantedAccountId) {
    selected = accounts.find((a) => a.id === wantedAccountId) || {
      id: wantedAccountId,
      name: input.accountName || undefined,
    }
  } else if (accounts.length === 1) {
    selected = accounts[0]
  } else if (accounts.length > 1) {
    warnings.push("Hay varias cuentas; no se seleccionó ninguna todavía. Usa cloudflare_account_select o ejecuta opencode-cloudflare configurar.")
  } else if (accounts.length === 0 && !warnings.length) {
    warnings.push("No se encontraron cuentas accesibles con estas credenciales.")
  }
  const saved = saveStoredAuth({
    ...draft,
    accountId: selected?.id,
    accountName: selected?.name,
  })
  return {
    connected: true,
    auth: publicAuthInfo(saved),
    verified,
    accounts,
    selectedAccount: selected,
    warnings,
    nextStep:
      accounts.length > 1 && !selected
        ? "Selecciona tu cuenta con opencode-cloudflare configurar o /cloudflare configurar."
        : undefined,
  }
}

export async function selectAccount(accountId) {
  if (!accountId) throw new CloudflareError("Debes indicar accountId.")
  const stored = loadStoredAuth()
  if (!stored) {
    throw new CloudflareError(
      'La configuración de cuenta solo se guarda con credenciales almacenadas. Conecta primero con "opencode-cloudflare conectar".',
    )
  }
  const accounts = await listAccounts(stored)
  const found = accounts.find((a) => a.id === accountId || a.name === accountId)
  if (!found) {
    const lines = accounts.map((a) => `- ${a.name} (${a.id})`).join("\n")
    throw new CloudflareError(`No se encontró la cuenta "${accountId}". Cuentas disponibles:\n${lines || "(ninguna)"}`)
  }
  const saved = saveStoredAuth({
    ...stored,
    accountId: found.id,
    accountName: found.name,
  })
  return { selectedAccount: found, auth: publicAuthInfo(saved) }
}

export function disconnectCloudflare() {
  const removed = deleteStoredAuth()
  const env = resolveAuth()
  return {
    removedStoredCredentials: removed,
    stillConnectedViaEnv: Boolean(env && env.source === "env"),
    message: removed
      ? "Credenciales globales de Cloudflare eliminadas."
      : "No había credenciales guardadas de Cloudflare.",
  }
}

export async function statusCloudflare({ verify = true, auth } = {}) {
  const active = auth || resolveAuth()
  if (!active) {
    return {
      connected: false,
      message:
        'No hay una cuenta de Cloudflare conectada. Conéctate desde el diálogo Conectar/Integraciones de OpenCode (Cloudflare API MCP OAuth, recomendado, o Cloudflare) o ejecuta "opencode-cloudflare conectar" en la terminal.',
    }
  }
  const info = publicAuthInfo(active)
  if (active.source === "env") {
    info.note = "Usando credenciales desde variables de entorno (CLOUDFLARE_API_TOKEN o CLOUDFLARE_EMAIL + CLOUDFLARE_API_KEY)."
  }
  let verification = null
  let accounts = null
  let error = null
  if (verify) {
    try {
      verification = await verifyAuth(active)
    } catch (err) {
      error = err?.message || String(err)
    }
    if (!error) {
      try {
        accounts = await listAccounts(active)
      } catch (err) {
        accounts = { error: err?.message || String(err) }
      }
    }
  }
  let selectedAccount = active.accountId
    ? { id: active.accountId, name: active.accountName || null }
    : null
  if (!selectedAccount && Array.isArray(accounts) && accounts.length === 1) {
    selectedAccount = accounts[0]
  }
  return {
    connected: true,
    auth: info,
    verification,
    verificationError: error,
    selectedAccount,
    accounts,
  }
}

export async function listZones({ name, page = 1, perPage = 50 } = {}, auth) {
  const query = { page, per_page: Math.min(Number(perPage) || 50, 50) }
  if (name) query.name = name
  const { result, result_info } = await cfPaginate("/zones", query, auth)
  return {
    zones: (Array.isArray(result) ? result : []).map((zone) => ({
      id: zone.id,
      name: zone.name,
      status: zone.status,
      paused: zone.paused,
      type: zone.type,
      nameServers: zone.name_servers,
      accountId: zone.account?.id,
      accountName: zone.account?.name,
      plan: zone.plan?.name,
      createdAt: zone.created_on,
    })),
    resultInfo: result_info,
  }
}

export function isZoneId(value) {
  return typeof value === "string" && /^[a-f0-9]{32}$/i.test(value)
}

export async function resolveZoneId(zone, auth) {
  if (!zone || typeof zone !== "string") throw new CloudflareError("Debes indicar el nombre o ID de la zona (dominio).")
  if (isZoneId(zone)) return zone
  const json = await cfRequest("/zones", { auth, query: { name: zone.trim().toLowerCase(), per_page: 5 } })
  const matches = Array.isArray(json.result) ? json.result : []
  const exact = matches.find((z) => String(z.name).toLowerCase() === zone.trim().toLowerCase())
  if (!exact) {
    const available = matches.map((z) => z.name).join(", ")
    throw new CloudflareError(
      `No se encontró la zona "${zone}" en la cuenta de Cloudflare${available ? ` (coincidencias: ${available})` : ""}. Verifica el dominio o usa cloudflare_zones_list.`,
    )
  }
  return exact.id
}

export async function listDnsRecords({ zone, type, name, page = 1, perPage = 100 } = {}, auth) {
  const zoneId = await resolveZoneId(zone, auth)
  const query = { page, per_page: Math.min(Number(perPage) || 100, 5000) }
  if (type) query.type = String(type).toUpperCase()
  if (name) query.name = name
  const json = await cfRequest(`/zones/${zoneId}/dns_records`, { auth, query })
  const records = Array.isArray(json.result) ? json.result : []
  return {
    zoneId,
    records: records.map((r) => ({
      id: r.id,
      type: r.type,
      name: r.name,
      content: r.content,
      proxied: r.proxied,
      ttl: r.ttl,
      priority: r.priority,
      comment: r.comment,
      tags: r.tags,
      modifiedOn: r.modified_on,
    })),
    resultInfo: json.result_info,
  }
}

export async function createDnsRecord({ zone, record }, auth) {
  const zoneId = await resolveZoneId(zone, auth)
  const body = normalizeDnsBody(record)
  const json = await cfRequest(`/zones/${zoneId}/dns_records`, { method: "POST", body, auth })
  return { zoneId, record: json.result }
}

export async function updateDnsRecord({ zone, recordId, patch }, auth) {
  if (!recordId) throw new CloudflareError("Debes indicar recordId.")
  const zoneId = await resolveZoneId(zone, auth)
  const body = normalizeDnsBody(patch)
  if (!Object.keys(body).length) throw new CloudflareError("Indica al menos un campo del registro DNS a actualizar.")
  const json = await cfRequest(`/zones/${zoneId}/dns_records/${recordId}`, { method: "PATCH", body, auth })
  return { zoneId, record: json.result }
}

export async function deleteDnsRecord({ zone, recordId }, auth) {
  if (!recordId) throw new CloudflareError("Debes indicar recordId.")
  const zoneId = await resolveZoneId(zone, auth)
  const json = await cfRequest(`/zones/${zoneId}/dns_records/${recordId}`, { method: "DELETE", auth })
  return { zoneId, deleted: true, result: json.result }
}

function normalizeDnsBody(input) {
  const body = {}
  if (!input || typeof input !== "object") return body
  const fields = ["type", "name", "content", "ttl", "proxied", "priority", "comment", "tags", "data"]
  for (const field of fields) {
    if (input[field] !== undefined && input[field] !== null) body[field] = input[field]
  }
  if (body.type) body.type = String(body.type).toUpperCase()
  if (body.ttl !== undefined) body.ttl = Number(body.ttl)
  if (body.priority !== undefined) body.priority = Number(body.priority)
  return body
}

export async function listWorkers(accountId, auth) {
  const accId = await resolveAccountId(accountId, auth)
  const json = await cfRequest(`/accounts/${accId}/workers/scripts`, { auth })
  const scripts = (Array.isArray(json.result) ? json.result : []).map((s) => ({
    id: s.id,
    tag: s.tag,
    etag: s.etag,
    modifiedOn: s.modified_on,
    createdOn: s.created_on,
    usageModel: s.usage_model,
    compatibilityDate: s.compatibility_date,
    handlers: s.handlers,
    lastDeployedFrom: s.last_deployed_from,
  }))
  return { accountId: accId, workers: scripts, resultInfo: json.result_info }
}

export async function uploadWorker({ accountId, scriptName, code, metadata, auth }) {
  const accId = await resolveAccountId(accountId, auth)
  const name = String(scriptName || metadata?.main_module || "worker").replace(/[^a-zA-Z0-9_-]/g, "-")
  const form = new FormData()
  const finalMetadata = { ...metadata, main_module: "worker.mjs" }
  form.append("metadata", JSON.stringify(finalMetadata))
  form.append("worker.mjs", new Blob([code], { type: "application/javascript+module" }), "worker.mjs")
  const json = await cfRequest(`/accounts/${accId}/workers/scripts/${encodeURIComponent(name)}`, {
    method: "PUT",
    formData: form,
    auth,
  })
  let url = null
  let subdomainNote = null
  try {
    const sub = await cfRequest(`/accounts/${accId}/workers/subdomain`, { auth })
    const subdomain = sub.result?.subdomain
    if (subdomain) {
      await cfRequest(`/accounts/${accId}/workers/scripts/${encodeURIComponent(name)}/subdomain`, {
        method: "POST",
        body: { enabled: true, previews_enabled: false },
        auth,
      })
      url = `https://${name}.${subdomain}.workers.dev`
    } else {
      subdomainNote = "La cuenta no tiene workers.dev configurado; configura un dominio/ruta para exponer el Worker."
    }
  } catch (error) {
    subdomainNote = `El Worker se subió, pero no se pudo habilitar workers.dev: ${error?.message || error}`
  }
  return {
    accountId: accId,
    scriptName: name,
    result: json.result,
    url,
    subdomainNote,
    compatibilityDate: finalMetadata.compatibility_date,
    bindings: (finalMetadata.bindings || []).map((b) => ({ type: b.type, name: b.name })),
  }
}

export async function listPagesProjects(accountId, auth) {
  const accId = await resolveAccountId(accountId, auth)
  const projects = []
  for (let page = 1; page <= 10; page++) {
    const json = await cfRequest(`/accounts/${accId}/pages/projects`, { auth, query: { page, per_page: 10 } })
    const items = Array.isArray(json.result) ? json.result : []
    projects.push(...items)
    const totalPages = Number(json.result_info?.total_pages || 1)
    if (page >= totalPages) break
  }
  return {
    accountId: accId,
    projects: projects.map((p) => ({
      name: p.name,
      id: p.id,
      subdomain: p.subdomain,
      domains: p.domains,
      productionBranch: p.production_branch,
      productionUrl: p.canonical_deployment?.url || (p.subdomain ? `https://${p.subdomain}.pages.dev` : null),
      latestDeployment: p.latest_deployment
        ? {
            id: p.latest_deployment.id,
            environment: p.latest_deployment.environment,
            url: p.latest_deployment.url,
            createdOn: p.latest_deployment.created_on,
          }
        : null,
      createdOn: p.created_on,
    })),
  }
}

export async function ensurePagesProject({ accountId, projectName, productionBranch = "main", auth }) {
  const accId = await resolveAccountId(accountId, auth)
  let project = null
  try {
    const json = await cfRequest(`/accounts/${accId}/pages/projects/${encodeURIComponent(projectName)}`, { auth })
    project = json.result
  } catch (error) {
    if (!(error instanceof CloudflareError) || error.status !== 404) throw error
  }
  let created = false
  if (!project) {
    try {
      const json = await cfRequest(`/accounts/${accId}/pages/projects`, {
        method: "POST",
        body: { name: projectName, production_branch: productionBranch },
        auth,
      })
      project = json.result
      created = true
    } catch (error) {
      if (error instanceof CloudflareError && error.status === 409) {
        const json = await cfRequest(`/accounts/${accId}/pages/projects/${encodeURIComponent(projectName)}`, { auth })
        project = json.result
      } else {
        throw error
      }
    }
  }
  return {
    accountId: accId,
    project,
    productionBranch: project?.production_branch || productionBranch,
    created,
  }
}

export async function rawApiRequest({ method = "GET", path, query, body, accountId }, auth) {
  const upper = String(method || "GET").toUpperCase()
  if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(upper)) {
    throw new CloudflareError(`Método HTTP no permitido: ${method}`)
  }
  if (!path || typeof path !== "string") throw new CloudflareError("Debes indicar el path de la API de Cloudflare.")
  let normalized = path.trim()
  if (normalized.includes("..")) throw new CloudflareError("El path no puede contener '..'.")
  if (/^https?:\/\//i.test(normalized)) {
    const url = new URL(normalized)
    if (url.hostname !== "api.cloudflare.com") {
      throw new CloudflareError("Solo se permiten URLs de https://api.cloudflare.com/client/v4/...")
    }
    normalized = url.pathname.replace(/^\/client\/v4/, "")
    if (url.search) {
      const params = Object.fromEntries(url.searchParams.entries())
      query = { ...params, ...(query || {}) }
    }
  }
  if (normalized.startsWith("/client/v4")) normalized = normalized.slice("/client/v4".length)
  if (!normalized.startsWith("/")) normalized = `/${normalized}`
  if (normalized.includes("..")) throw new CloudflareError("El path no puede contener '..'.")
  if (normalized.includes("{account_id}")) {
    const accId = await resolveAccountId(accountId, auth)
    normalized = normalized.replaceAll("{account_id}", accId)
  }
  const json = await cfRequest(normalized, { method: upper, query, body: upper === "GET" || upper === "HEAD" ? undefined : body, auth })
  return {
    method: upper,
    path: normalized,
    success: json.success,
    result: json.result,
    resultInfo: json.result_info,
    messages: json.messages,
  }
}
