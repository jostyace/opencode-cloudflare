import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const PLUGIN_ID = "cloudflare"
export const AUTH_VERSION = 1

export function configDir() {
  if (process.env.OPENCODE_CLOUDFLARE_CONFIG_DIR) return process.env.OPENCODE_CLOUDFLARE_CONFIG_DIR
  if (process.env.OPENCODE_CONFIG_DIR) return join(process.env.OPENCODE_CONFIG_DIR, "cloudflare")
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
  return join(base, "opencode", "cloudflare")
}

export function authFilePath() {
  return join(configDir(), "auth.json")
}

export function toolsDir() {
  return join(configDir(), "tools")
}

export function loadStoredAuth() {
  const file = authFilePath()
  if (!existsSync(file)) return null
  let raw
  try {
    raw = readFileSync(file, "utf8")
  } catch (error) {
    throw new Error(`No se pudo leer ${file}: ${error?.message || error}`)
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`El archivo de credenciales de Cloudflare está dañado: ${file}. Vuelve a conectar con "opencode-cloudflare conectar".`)
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`El archivo de credenciales de Cloudflare no es válido: ${file}.`)
  }
  if (parsed.authType === "api_token") {
    if (!parsed.apiToken || typeof parsed.apiToken !== "string") {
      throw new Error(`Falta el API Token en ${file}. Vuelve a conectar con "opencode-cloudflare conectar".`)
    }
    return normalizeStored(parsed)
  }
  if (parsed.authType === "global_key") {
    if (!parsed.email || !parsed.globalApiKey) {
      throw new Error(`Faltan email o Global API Key en ${file}. Vuelve a conectar con "opencode-cloudflare conectar".`)
    }
    return normalizeStored(parsed)
  }
  if (parsed.authType === "oauth") {
    if (!parsed.oauthAccessToken && !parsed.oauthRefreshToken) {
      throw new Error(`Falta la sesión OAuth de Cloudflare MCP en ${file}. Vuelve a conectar Cloudflare MCP desde Conectar/Integraciones.`)
    }
    return normalizeStored(parsed)
  }
  throw new Error(`Tipo de autenticación desconocido en ${file}. Vuelve a conectar con "opencode-cloudflare conectar".`)
}

function optionalString(value) {
  return typeof value === "string" && value ? value : undefined
}

function optionalNumber(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

function normalizeStored(data) {
  return {
    version: AUTH_VERSION,
    authType: data.authType,
    apiToken: optionalString(data.apiToken),
    email: optionalString(data.email),
    globalApiKey: optionalString(data.globalApiKey),
    oauthAccessToken: optionalString(data.oauthAccessToken),
    oauthRefreshToken: optionalString(data.oauthRefreshToken),
    oauthExpiresAt: optionalNumber(data.oauthExpiresAt),
    oauthTokenEndpoint: optionalString(data.oauthTokenEndpoint),
    oauthClientId: optionalString(data.oauthClientId),
    oauthScope: optionalString(data.oauthScope),
    oauthIssuer: optionalString(data.oauthIssuer),
    oauthServerUrl: optionalString(data.oauthServerUrl),
    oauthIntegrationId: optionalString(data.oauthIntegrationId),
    oauthCredentialId: optionalString(data.oauthCredentialId),
    oauthEmail: optionalString(data.oauthEmail),
    accountId: optionalString(data.accountId),
    accountName: optionalString(data.accountName),
    connectedAt: data.connectedAt || undefined,
    updatedAt: data.updatedAt || undefined,
    source: "stored",
  }
}

function authFieldsForSave(input) {
  if (input.authType === "oauth") {
    return {
      oauthAccessToken: optionalString(input.oauthAccessToken),
      oauthRefreshToken: optionalString(input.oauthRefreshToken),
      oauthExpiresAt: optionalNumber(input.oauthExpiresAt),
      oauthTokenEndpoint: optionalString(input.oauthTokenEndpoint),
      oauthClientId: optionalString(input.oauthClientId),
      oauthScope: optionalString(input.oauthScope),
      oauthIssuer: optionalString(input.oauthIssuer),
      oauthServerUrl: optionalString(input.oauthServerUrl),
      oauthIntegrationId: optionalString(input.oauthIntegrationId),
      oauthCredentialId: optionalString(input.oauthCredentialId),
      oauthEmail: optionalString(input.oauthEmail),
    }
  }
  if (input.authType === "api_token") return { apiToken: input.apiToken }
  return { email: input.email, globalApiKey: input.globalApiKey }
}

export function saveStoredAuth(input) {
  const dir = configDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch {}
  const now = new Date().toISOString()
  const existing = (() => {
    try {
      return loadStoredAuth()
    } catch {
      return null
    }
  })()
  const data = {
    version: AUTH_VERSION,
    authType: input.authType,
    ...authFieldsForSave(input),
    accountId: input.accountId || undefined,
    accountName: input.accountName || undefined,
    connectedAt: input.connectedAt || existing?.connectedAt || now,
    updatedAt: now,
  }
  const file = authFilePath()
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 })
  try {
    chmodSync(tmp, 0o600)
  } catch {}
  try {
    renameSync(tmp, file)
  } catch (error) {
    try {
      rmSync(tmp, { force: true })
    } catch {}
    throw error
  }
  try {
    chmodSync(file, 0o600)
  } catch {}
  try {
    chmodSync(dirname(file), 0o700)
  } catch {}
  return normalizeStored(data)
}

export function deleteStoredAuth() {
  const file = authFilePath()
  if (!existsSync(file)) return false
  rmSync(file, { force: true })
  return true
}

export function getEnvAuth() {
  const token = (process.env.CLOUDFLARE_API_TOKEN || "").trim()
  if (token) {
    return {
      authType: "api_token",
      apiToken: token,
      accountId: (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim() || undefined,
      source: "env",
    }
  }
  const email = (process.env.CLOUDFLARE_EMAIL || "").trim()
  const globalKey = (process.env.CLOUDFLARE_GLOBAL_API_KEY || process.env.CLOUDFLARE_API_KEY || "").trim()
  if (email && globalKey) {
    return {
      authType: "global_key",
      email,
      globalApiKey: globalKey,
      accountId: (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim() || undefined,
      source: "env",
    }
  }
  return null
}

export function resolveAuth() {
  const stored = loadStoredAuth()
  if (stored) {
    if (!stored.accountId && process.env.CLOUDFLARE_ACCOUNT_ID) {
      stored.accountId = process.env.CLOUDFLARE_ACCOUNT_ID.trim() || undefined
    }
    return stored
  }
  return getEnvAuth()
}

export function authHeaders(auth) {
  if (!auth) throw new Error("No hay una cuenta de Cloudflare conectada.")
  if (auth.authType === "api_token") return { Authorization: `Bearer ${auth.apiToken}` }
  if (auth.authType === "global_key") {
    return { "X-Auth-Email": auth.email, "X-Auth-Key": auth.globalApiKey }
  }
  if (auth.authType === "oauth") return { Authorization: `Bearer ${auth.oauthAccessToken}` }
  throw new Error("Tipo de autenticación de Cloudflare no soportado.")
}

export function maskSecret(value) {
  if (!value) return "(vacío)"
  const s = String(value)
  if (s.length <= 8) return "••••••••"
  return `${s.slice(0, 4)}…${s.slice(-4)}`
}

export function publicAuthInfo(auth) {
  if (!auth) return null
  const authType = auth.authType === "oauth" ? "oauth" : auth.authType === "api_token" ? "api_token" : "global_key"
  let credential
  if (authType === "oauth") {
    const scopes = String(auth.oauthScope || "")
      .split(/\s+/)
      .filter(Boolean)
    credential = {
      accessToken: maskSecret(auth.oauthAccessToken),
      email: auth.oauthEmail || null,
      scope: scopes.length ? `${scopes.slice(0, 6).join(" ")}${scopes.length > 6 ? ` … (${scopes.length} scopes)` : ""}` : null,
      scopeCount: scopes.length,
      fullAccess:
        scopes.includes("workers-scripts.write") &&
        scopes.includes("dns.write") &&
        scopes.includes("page.write"),
      expiresAt: auth.oauthExpiresAt || null,
      integrationId: auth.oauthIntegrationId || null,
      serverUrl: auth.oauthServerUrl || null,
    }
  } else if (authType === "api_token") {
    credential = maskSecret(auth.apiToken)
  } else {
    credential = { email: auth.email, globalApiKey: maskSecret(auth.globalApiKey) }
  }
  return {
    connected: true,
    authType,
    source: auth.source || "stored",
    credential,
    accountId: auth.accountId || null,
    accountName: auth.accountName || null,
    connectedAt: auth.connectedAt || null,
    updatedAt: auth.updatedAt || null,
    configFile: auth.source === "stored" ? authFilePath() : null,
  }
}
