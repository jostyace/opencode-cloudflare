import { deleteStoredAuth, loadStoredAuth, saveStoredAuth } from "./auth.mjs"

export const CLOUDFLARE_INTEGRATION_ID = "cloudflare"
export const CLOUDFLARE_INTEGRATION_NAME = "Cloudflare"

// Permissions pre-selected in Cloudflare's API token template URL.
// Keys are Cloudflare user-token short permission keys (see Cloudflare docs:
// fundamentals/api/how-to/account-owned-token-template).
export const CLOUDFLARE_TOKEN_PERMISSIONS = [
  { key: "workers_scripts", type: "edit" },
  { key: "page", type: "edit" },
  { key: "zone", type: "read" },
  { key: "dns", type: "edit" },
  { key: "account_settings", type: "read" },
]

export function cloudflareTokenTemplateUrl(name = "OpenCode Cloudflare") {
  const encodedPermissions = encodeURIComponent(JSON.stringify(CLOUDFLARE_TOKEN_PERMISSIONS))
  return `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodedPermissions}&accountId=%2A&zoneId=all&name=${encodeURIComponent(name)}`
}

export const CLOUDFLARE_TOKEN_TEMPLATE_URL = cloudflareTokenTemplateUrl()

export const CLOUDFLARE_AUTH_FORM = [
  {
    key: "authType",
    type: "string",
    title: "Tipo de autenticación",
    description: "Elige API Token (recomendado) o Global API Key + email.",
    required: true,
    default: "api_token",
    options: [
      {
        value: "api_token",
        label: "API Token (recomendado)",
        description: "Token de Cloudflare con permisos para Workers, Pages y DNS.",
      },
      {
        value: "global_key",
        label: "Global API Key + email",
        description: "Clave global heredada; requiere el email de la cuenta.",
      },
    ],
  },
  {
    key: "openCloudflareDashboard",
    type: "external",
    title: "Abrir Cloudflare y crear el API Token",
    description:
      "Abre el panel de Cloudflare con los permisos de Workers, Pages, DNS y lectura de zonas/cuenta ya seleccionados. Pulsa «Crear token», cópialo y vuelve aquí; después pulsa «He completado» y pégalo cuando OpenCode te pida la clave. Si eliges Global API Key, también puedes copiarla desde esa misma página.",
    url: CLOUDFLARE_TOKEN_TEMPLATE_URL,
  },
  {
    key: "email",
    type: "string",
    title: "Email de Cloudflare",
    description: "Solo necesario si eliges Global API Key + email.",
    format: "email",
    placeholder: "tu@email.com",
    required: true,
    when: [{ key: "authType", op: "eq", value: "global_key" }],
  },
]

export function cloudflareKeyMethod() {
  return {
    type: "key",
    label: "API Token o Global API Key",
    form: CLOUDFLARE_AUTH_FORM,
  }
}

/** Registers Cloudflare in OpenCode's native integrations/settings and `opencode auth`. */
export async function registerCloudflareIntegration(ctx) {
  await ctx.integration.transform((editor) => {
    editor.update(CLOUDFLARE_INTEGRATION_ID, (integration) => {
      integration.name = CLOUDFLARE_INTEGRATION_NAME
    })
    editor.method.update({
      integrationID: CLOUDFLARE_INTEGRATION_ID,
      method: cloudflareKeyMethod(),
    })
  })
}

function safeLoadStoredAuth() {
  try {
    return loadStoredAuth()
  } catch {
    return null
  }
}

function credentialToAuth(credential, existing) {
  if (!credential || credential.type !== "key" || !credential.key) return null
  const metadata = credential.metadata && typeof credential.metadata === "object" ? credential.metadata : {}
  const key = String(credential.key).trim()
  if (!key) return null
  const rawType = metadata.authType
  const authType = rawType === "global_key" || (!rawType && metadata.email) ? "global_key" : "api_token"
  if (authType === "global_key") {
    const email = typeof metadata.email === "string" ? metadata.email.trim() : ""
    if (!email) return null
    const same =
      existing?.authType === "global_key" &&
      existing.email?.toLowerCase() === email.toLowerCase() &&
      existing.globalApiKey === key
    return {
      authType: "global_key",
      email,
      globalApiKey: key,
      accountId: same ? existing.accountId : undefined,
      accountName: same ? existing.accountName : undefined,
    }
  }
  const same = existing?.authType === "api_token" && existing.apiToken === key
  return {
    authType: "api_token",
    apiToken: key,
    accountId: same ? existing.accountId : undefined,
    accountName: same ? existing.accountName : undefined,
  }
}

/** True when OpenCode has an active Cloudflare credential stored in its own credential store. */
export async function hasActiveCloudflareConnection(ctx) {
  try {
    return Boolean(await ctx.integration.connection.active(CLOUDFLARE_INTEGRATION_ID))
  } catch {
    return false
  }
}

/**
 * Copies the active Cloudflare credential stored by OpenCode into our global auth.json,
 * so tools and the `opencode-cloudflare` CLI use whatever the Settings/Connect UI saved.
 */
export async function syncCloudflareAuthFromOpenCode(ctx, { onEmpty = "keep" } = {}) {
  let active
  try {
    active = await ctx.integration.connection.active(CLOUDFLARE_INTEGRATION_ID)
  } catch (error) {
    console.warn(`[cloudflare] no se pudo leer la conexión de OpenCode: ${error?.message || error}`)
    return { status: "error", error }
  }
  if (!active) {
    if (onEmpty === "delete") deleteStoredAuth()
    return { status: "empty" }
  }
  if (active.type !== "credential") {
    return { status: "unsupported", connection: active }
  }
  let credential
  try {
    credential = await ctx.integration.connection.resolve(active)
  } catch (error) {
    console.warn(`[cloudflare] no se pudo resolver la credencial de OpenCode: ${error?.message || error}`)
    return { status: "error", connection: active, error }
  }
  const existing = safeLoadStoredAuth()
  const auth = credentialToAuth(credential, existing)
  if (!auth) {
    return { status: "invalid", connection: active }
  }
  try {
    const saved = saveStoredAuth(auth)
    return { status: "synced", connection: active, auth: saved }
  } catch (error) {
    console.warn(`[cloudflare] no se pudo guardar la credencial de OpenCode: ${error?.message || error}`)
    return { status: "error", connection: active, error }
  }
}

/**
 * Keeps auth.json in sync when the user connects, switches or disconnects Cloudflare
 * from OpenCode's Settings / Connect UI or via `opencode auth`.
 */
export function watchCloudflareCredentials(ctx) {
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
          await syncCloudflareAuthFromOpenCode(ctx, { onEmpty: "keep" })
          continue
        }
        if (event.type !== "credential.updated" && event.type !== "credential.switched") continue
        if (event.data?.integrationID !== CLOUDFLARE_INTEGRATION_ID) continue
        const result = await syncCloudflareAuthFromOpenCode(ctx, {
          onEmpty: event.type === "credential.updated" ? "delete" : "keep",
        })
        if (result.status === "invalid") {
          console.warn("[cloudflare] la credencial de OpenCode está incompleta; se ignora.")
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        console.warn(`[cloudflare] no se pudo observar credenciales de OpenCode: ${error?.message || error}`)
      }
    }
  })()
  return () => {
    controller.abort()
    void task.catch(() => {})
  }
}
