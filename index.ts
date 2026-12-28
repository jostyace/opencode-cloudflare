// @ts-nocheck
import { Plugin } from "@opencode/plugin"
import { authFilePath, getEnvAuth, loadStoredAuth } from "./lib/auth.mjs"
import {
  connectCloudflare,
  createDnsRecord,
  deleteDnsRecord,
  disconnectCloudflare,
  listAccounts,
  listDnsRecords,
  listPagesProjects,
  listWorkers,
  listZones,
  rawApiRequest,
  selectAccount,
  statusCloudflare,
  updateDnsRecord,
} from "./lib/api.mjs"
import {
  detectDeployTarget,
  deployAuto,
  deployPages,
  deployWorker,
} from "./lib/deploy.mjs"
import { sanitizePagesName, sanitizeWorkerName } from "./lib/config.mjs"
import {
  hasActiveCloudflareConnection,
  registerCloudflareIntegration,
  syncCloudflareAuthFromOpenCode,
  watchCloudflareCredentials,
} from "./lib/integration.mjs"
import {
  MCP_INTEGRATION_ID,
  MCP_SERVER_NAME,
  getMcpServerInfo,
  hasActiveMcpConnection,
  registerCloudflareMcp,
  syncMcpOAuthFromOpenCode,
  watchMcpCredentials,
} from "./lib/mcp.mjs"

const NAMESPACE = "cloudflare"

function jsonText(value) {
  return JSON.stringify(value, null, 2)
}

function ok(value) {
  return { content: typeof value === "string" ? value : jsonText(value) }
}

function fail(error) {
  const message = error?.message || String(error)
  return { content: `❌ ${message}` }
}

function fmtAuthType(authType) {
  if (authType === "global_key") return "Global API Key + email"
  if (authType === "oauth") return "OAuth MCP (Cloudflare API MCP)"
  return "API Token"
}

async function syncMcpAuth(ctx, options = {}) {
  try {
    return await syncMcpOAuthFromOpenCode(ctx, options)
  } catch (error) {
    console.warn(`[cloudflare] no se pudo sincronizar OAuth MCP: ${error?.message || error}`)
    return { status: "error", error }
  }
}

async function getMcpState(ctx) {
  const info = await getMcpServerInfo(ctx)
  const status = info?.status?.status || (info ? "unknown" : "not_registered")
  return {
    serverName: MCP_SERVER_NAME,
    integrationId: info?.integrationID || MCP_INTEGRATION_ID,
    status,
    connected: status === "connected",
    error: info?.status?.error || null,
  }
}

function fmtMcpState(mcp) {
  if (!mcp) return null
  const detail = mcp.error ? ` (${mcp.error})` : ""
  return `MCP ${mcp.serverName}: ${mcp.status}${detail} · integración ${mcp.integrationId}`
}

function cmdAuthStatusText(status) {
  if (!status.connected) {
    return [
      "Cloudflare: NO conectado.",
      "",
      "Para conectar de forma segura:",
      `  • OAuth MCP (recomendado): abre Conectar/Integraciones → ${MCP_SERVER_NAME} → OAuth. Se abrirá la pantalla oficial de Cloudflare (Authorize application / Grant access to Cloudflare API); elige «Full access» y autoriza.`,
      "  • API Token / Global Key (respaldo): en Conectar/Integraciones → Cloudflare pulsa «Abrir» para crear el token con permisos preconfigurados o ejecuta `opencode-cloudflare conectar` en la terminal.",
      "",
      "(También puedes definir CLOUDFLARE_API_TOKEN / CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY).",
      ...(status.mcp ? ["", fmtMcpState(status.mcp)] : []),
    ].join("\n")
  }
  const auth = status.auth || {}
  const lines = [
    "Cloudflare: conectado.",
    `Autenticación: ${fmtAuthType(auth.authType)} (${auth.source === "env" ? "variables de entorno" : auth.authType === "oauth" ? "OpenCode MCP OAuth" : "archivo global guardado"}).`,
  ]
  if (auth.authType === "oauth") {
    const expires = auth.credential?.expiresAt ? new Date(auth.credential.expiresAt).toISOString() : "sin expiración conocida"
    lines.push(`Sesión OAuth: ${auth.credential?.accessToken} · expira: ${expires}`)
    if (auth.credential?.scopeCount) {
      lines.push(`Permisos: ${auth.credential.scopeCount} scopes${auth.credential.fullAccess ? " (Full access)" : ""}`)
    }
    if (auth.credential?.email) lines.push(`Email: ${auth.credential.email}`)
  } else if (auth.authType === "api_token") lines.push(`Token: ${auth.credential}`)
  else lines.push(`Email: ${auth.credential?.email} · Global API Key: ${auth.credential?.globalApiKey}`)
  if (auth.configFile) lines.push(`Archivo: ${auth.configFile}`)
  if (status.mcp) lines.push(fmtMcpState(status.mcp))
  if (status.verification) {
    const extra = status.verification.expiresOn
      ? `, expira ${status.verification.expiresOn}`
      : status.verification.email
        ? `, ${status.verification.email}`
        : ""
    lines.push(`Verificación: OK (${status.verification.status}${extra}).`)
  } else if (status.verificationError) {
    lines.push(`Verificación: ERROR — ${status.verificationError}`)
  }
  if (status.selectedAccount) {
    lines.push(`Cuenta activa: ${status.selectedAccount.name || "(sin nombre)"} (${status.selectedAccount.id}).`)
  } else {
    lines.push("Cuenta activa: ninguna seleccionada.")
  }
  if (Array.isArray(status.accounts)) {
    if (status.accounts.length) {
      lines.push("Cuentas accesibles:")
      for (const acc of status.accounts) {
        const mark = status.selectedAccount?.id === acc.id ? "*" : "-"
        lines.push(`  ${mark} ${acc.name} (${acc.id})`)
      }
    }
  } else if (status.accounts?.error) {
    lines.push(`No se pudieron listar cuentas: ${status.accounts.error}`)
  }
  return lines.join("\n")
}

function buildContextTools(ctx) {
  const defaultDir = () => ctx.location?.directory || process.cwd()

  async function assertPermission(context, action, resources, save = []) {
    if (!ctx.permission?.assert) return
    await ctx.permission.assert({
      sessionID: context.sessionID,
      agent: context.agent,
      source: { type: "tool", messageID: context.messageID, id: context.id },
      action,
      resources,
      save,
    })
  }

  return [
    {
      name: "auth_status",
      description:
        "Muestra si hay una cuenta de Cloudflare conectada (OAuth MCP, API Token o Global API Key + email), el estado del servidor Cloudflare API MCP, la cuenta activa, las cuentas accesibles y el resultado de verificar las credenciales. Úsala antes de cualquier operación de Cloudflare.",
      input: {
        type: "object",
        properties: {
          verify: {
            type: "boolean",
            description: "Verificar las credenciales contra la API de Cloudflare (por defecto true).",
          },
        },
        additionalProperties: false,
      },
      execute: async (input, context) => {
        try {
          await syncMcpAuth(ctx, { onEmpty: "keep" })
          const status = await statusCloudflare({ verify: input?.verify !== false })
          status.mcp = await getMcpState(ctx)
          return ok(status)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "auth_connect",
      description:
        "Conecta Cloudflare. Prefiere SIEMPRE OAuth MCP: pide al usuario abrir Conectar/Integraciones → cloudflare-api → OAuth, donde se abre la pantalla oficial de Cloudflare (Authorize application / Grant access to Cloudflare API) y debe elegir «Full access». Como respaldo puede usar el diálogo Conectar/Integraciones → Cloudflare (API Token/Global Key con botón «Abrir»), `opencode-cloudflare conectar` en terminal o variables de entorno CLOUDFLARE_API_TOKEN / CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY; si se pasan secretos como parámetros quedarán en el historial de la conversación. Verifica las credenciales, lista cuentas y guarda en ~/.config/opencode/cloudflare/auth.json (permisos 0600).",
      input: {
        type: "object",
        properties: {
          authType: {
            type: "string",
            enum: ["api_token", "global_key"],
            description: "Tipo de autenticación. Si se omite se deduce de los campos enviados.",
          },
          apiToken: { type: "string", description: "API Token de Cloudflare (recomendado)." },
          email: { type: "string", description: "Email de la cuenta de Cloudflare (solo Global API Key)." },
          globalApiKey: { type: "string", description: "Global API Key de Cloudflare (solo si el usuario la eligió)." },
          accountId: {
            type: "string",
            description: "ID o nombre de la cuenta a seleccionar tras conectar (opcional).",
          },
        },
        additionalProperties: false,
      },
      execute: async (input, context) => {
        try {
          const hasExplicit =
            Boolean(input?.apiToken) ||
            Boolean(input?.email) ||
            Boolean(input?.globalApiKey) ||
            Boolean(input?.authType)
          if (!hasExplicit) {
            await syncMcpAuth(ctx, { onEmpty: "keep" })
            if (loadStoredAuth()) {
              const status = await statusCloudflare({ verify: true })
              status.mcp = await getMcpState(ctx)
              return ok({ connected: true, alreadyConnected: true, ...status })
            }
          }
          let payload
          if (!hasExplicit) {
            const env = getEnvAuth()
            if (!env) {
              const mcp = await getMcpState(ctx)
              return ok({
                connected: false,
                mcp,
                instructions:
                  `No hay credenciales en los parámetros ni en variables de entorno. Pide al usuario que use OAuth MCP (recomendado): Conectar/Integraciones → ${MCP_SERVER_NAME} → OAuth; se abrirá la pantalla oficial de Cloudflare «Authorize application / Grant access to Cloudflare API» donde debe elegir «Full access» y autorizar. Como respaldo puede usar el diálogo Conectar/Integraciones → Cloudflare (API Token/Global Key con botón «Abrir») o ejecutar en la terminal: opencode-cloudflare conectar (entrada oculta del token). También puede usar !opencode-cloudflare conectar en el prompt o exportar CLOUDFLARE_API_TOKEN (o CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY). No le pidas que pegue el token en el chat salvo que él lo decida.`,
              })
            }
            payload = {
              authType: env.authType,
              apiToken: env.apiToken,
              email: env.email,
              globalApiKey: env.globalApiKey,
              accountId: input?.accountId,
            }
          } else {
            const authType =
              input.authType ||
              (input.apiToken ? "api_token" : "global_key")
            if (authType === "api_token" && !input.apiToken) {
              return fail(new Error("Falta apiToken para autenticación con API Token."))
            }
            if (authType === "global_key" && (!input.email || !input.globalApiKey)) {
              return fail(new Error("Faltan email y globalApiKey para autenticación con Global API Key."))
            }
            payload = {
              authType,
              apiToken: input.apiToken,
              email: input.email,
              globalApiKey: input.globalApiKey,
              accountId: input.accountId,
            }
          }
          const result = await connectCloudflare(payload)
          if (input?.accountId) {
            try {
              const sel = await selectAccount(input.accountId)
              result.selectedAccount = sel.selectedAccount
              result.auth = sel.auth
            } catch (error) {
              result.warnings = [
                ...(result.warnings || []),
                `La conexión se guardó, pero no se pudo seleccionar la cuenta "${input.accountId}": ${error?.message || error}`,
              ]
            }
          }
          if (hasExplicit) {
            result.securityNote =
              "Los secretos enviados como parámetros de herramienta quedan en el historial de la sesión. Si fue una prueba, considera rotar el token; para uso normal usa el diálogo Conectar/Integraciones de OpenCode o `opencode-cloudflare conectar`."
          }
          return ok(result)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "account_select",
      description:
        "Selecciona la cuenta de Cloudflare activa (por ID o nombre) para todas las operaciones globales (Workers, Pages, DNS cuando aplique). Requiere credenciales guardadas globalmente.",
      input: {
        type: "object",
        properties: {
          accountId: {
            type: "string",
            description: "ID o nombre de la cuenta de Cloudflare a seleccionar.",
          },
        },
        required: ["accountId"],
        additionalProperties: false,
      },
      execute: async (input) => {
        try {
          await syncMcpAuth(ctx, { onEmpty: "keep" })
          return ok(await selectAccount(input.accountId))
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "auth_disconnect",
      description:
        "Elimina las credenciales globales almacenadas de Cloudflare (~/.config/opencode/cloudflare/auth.json). Pide confirmación al usuario antes si no lo ha pedido explícitamente. No borra variables de entorno ni las credenciales guardadas en la configuración de integraciones de OpenCode (OAuth MCP o API Token/Global Key; indica al usuario desconectarlas allí si existen).",
      input: { type: "object", properties: {}, additionalProperties: false },
      execute: async (input, context) => {
        try {
          await assertPermission(context, "cloudflare_disconnect", ["cloudflare-auth"], ["cloudflare-auth"])
          const result = disconnectCloudflare()
          const keyActive = await hasActiveCloudflareConnection(ctx)
          const mcpActive = await hasActiveMcpConnection(ctx)
          if (keyActive || mcpActive) {
            result.opencodeCredentialActive = true
            const names = [mcpActive ? `"${MCP_SERVER_NAME}" (OAuth MCP)` : null, keyActive ? '"Cloudflare" (API Token/Global Key)' : null]
              .filter(Boolean)
              .join(" y ")
            result.warning =
              `También hay una credencial activa en la configuración de integraciones de OpenCode: ${names}. Desconéctala desde el diálogo Conectar/Integraciones o con \`opencode auth logout\` para que no se vuelva a importar.`
          }
          return ok(result)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "project_detect",
      description:
        "Inspecciona un proyecto local (sin tocar la red) y devuelve el tipo detectado (workers/pages), nombre sugerido, entrypoint del Worker, directorio de salida de Pages, wrangler config y scripts de package.json. Úsala antes de desplegar si no sabes cómo está configurado el proyecto.",
      input: {
        type: "object",
        properties: {
          projectDir: {
            type: "string",
            description: "Ruta absoluta del proyecto. Por defecto el directorio del proyecto actual.",
          },
        },
        additionalProperties: false,
      },
      execute: async (input) => {
        try {
          return ok(detectDeployTarget(input?.projectDir || defaultDir()))
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "zones_list",
      description:
        "Lista las zonas (dominios) de Cloudflare accesibles con la cuenta conectada. Úsala para obtener IDs de zona antes de gestionar DNS.",
      input: {
        type: "object",
        properties: {
          name: { type: "string", description: "Filtrar por nombre exacto de dominio (ej. ejemplo.com)." },
          perPage: { type: "integer", minimum: 1, maximum: 50, description: "Resultados por página (máx. 50)." },
        },
        additionalProperties: false,
      },
      execute: async (input) => {
        try {
          return ok(await listZones({ name: input?.name, perPage: input?.perPage }))
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "dns_list",
      description:
        "Lista los registros DNS de una zona de Cloudflare. Acepta el nombre del dominio (ej. ejemplo.com) o el ID de zona.",
      input: {
        type: "object",
        properties: {
          zone: { type: "string", description: "Nombre del dominio o ID de la zona." },
          type: {
            type: "string",
            description: "Filtrar por tipo de registro (A, AAAA, CNAME, TXT, MX, etc.).",
          },
          name: { type: "string", description: "Filtrar por nombre exacto del registro (FQDN)." },
          perPage: { type: "integer", minimum: 1, maximum: 5000, description: "Resultados por página." },
        },
        required: ["zone"],
        additionalProperties: false,
      },
      execute: async (input) => {
        try {
          return ok(await listDnsRecords({ zone: input.zone, type: input.type, name: input.name, perPage: input.perPage }))
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "dns_create",
      description:
        "Crea un registro DNS en una zona de Cloudflare. Requiere confirmación de permiso. Verifica antes que el registro no exista con cloudflare_dns_list.",
      input: {
        type: "object",
        properties: {
          zone: { type: "string", description: "Nombre del dominio o ID de la zona." },
          type: { type: "string", description: "Tipo de registro (A, AAAA, CNAME, TXT, MX, NS, etc.)." },
          name: { type: "string", description: "Nombre completo del registro (ej. www.ejemplo.com o @)." },
          content: { type: "string", description: "Contenido del registro (IP, hostname, texto...)." },
          ttl: { type: "integer", description: "TTL en segundos (1 = automático)." },
          proxied: { type: "boolean", description: "Si el tráfico pasa por el proxy de Cloudflare (nube naranja)." },
          priority: { type: "integer", description: "Prioridad para registros MX/SRV." },
          comment: { type: "string", description: "Comentario del registro." },
          tags: { type: "array", items: { type: "string" }, description: "Etiquetas del registro." },
        },
        required: ["zone", "type", "name", "content"],
        additionalProperties: false,
      },
      execute: async (input, context) => {
        try {
          await assertPermission(context, "cloudflare_dns_write", [input.zone], [input.zone])
          return ok(
            await createDnsRecord({
              zone: input.zone,
              record: {
                type: input.type,
                name: input.name,
                content: input.content,
                ttl: input.ttl,
                proxied: input.proxied,
                priority: input.priority,
                comment: input.comment,
                tags: input.tags,
              },
            }),
          )
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "dns_update",
      description:
        "Actualiza un registro DNS existente de Cloudflare (PATCH). Indica zone, recordId y solo los campos a cambiar. Requiere confirmación de permiso.",
      input: {
        type: "object",
        properties: {
          zone: { type: "string", description: "Nombre del dominio o ID de la zona." },
          recordId: { type: "string", description: "ID del registro DNS a actualizar." },
          type: { type: "string", description: "Nuevo tipo de registro." },
          name: { type: "string", description: "Nuevo nombre del registro." },
          content: { type: "string", description: "Nuevo contenido del registro." },
          ttl: { type: "integer", description: "Nuevo TTL en segundos." },
          proxied: { type: "boolean", description: "Nuevo estado del proxy de Cloudflare." },
          priority: { type: "integer", description: "Nueva prioridad (MX/SRV)." },
          comment: { type: "string", description: "Nuevo comentario." },
          tags: { type: "array", items: { type: "string" }, description: "Nuevas etiquetas." },
        },
        required: ["zone", "recordId"],
        additionalProperties: false,
      },
      execute: async (input, context) => {
        try {
          await assertPermission(context, "cloudflare_dns_write", [input.zone], [input.zone])
          return ok(
            await updateDnsRecord({
              zone: input.zone,
              recordId: input.recordId,
              patch: {
                type: input.type,
                name: input.name,
                content: input.content,
                ttl: input.ttl,
                proxied: input.proxied,
                priority: input.priority,
                comment: input.comment,
                tags: input.tags,
              },
            }),
          )
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "dns_delete",
      description:
        "Elimina un registro DNS de Cloudflare. Acción destructiva: requiere confirmación de permiso y el recordId exacto (obtenido con cloudflare_dns_list).",
      input: {
        type: "object",
        properties: {
          zone: { type: "string", description: "Nombre del dominio o ID de la zona." },
          recordId: { type: "string", description: "ID del registro DNS a eliminar." },
        },
        required: ["zone", "recordId"],
        additionalProperties: false,
      },
      execute: async (input, context) => {
        try {
          const resources = [`${input.zone}/${input.recordId}`]
          await assertPermission(context, "cloudflare_dns_delete", resources, resources)
          return ok(await deleteDnsRecord({ zone: input.zone, recordId: input.recordId }))
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "workers_list",
      description: "Lista los Workers desplegados en la cuenta de Cloudflare (ID, etiqueta, compatibilidad, última modificación).",
      input: {
        type: "object",
        properties: {
          accountId: { type: "string", description: "ID de cuenta (por defecto la cuenta activa)." },
        },
        additionalProperties: false,
      },
      execute: async (input) => {
        try {
          return ok(await listWorkers(input?.accountId))
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "pages_list",
      description: "Lista los proyectos de Cloudflare Pages de la cuenta (subdominio, dominios, URL de producción y último deployment).",
      input: {
        type: "object",
        properties: {
          accountId: { type: "string", description: "ID de cuenta (por defecto la cuenta activa)." },
        },
        additionalProperties: false,
      },
      execute: async (input) => {
        try {
          return ok(await listPagesProjects(input?.accountId))
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "workers_deploy",
      description:
        "Despliega un Worker en Cloudflare directamente por API (empaqueta TS/JS con esbuild, aplica vars y bindings de wrangler.toml/jsonc, sube el módulo y habilita workers.dev). No usa Wrangler porque workerd no funciona en Android. Requiere confirmación de permiso. Para proyectos nuevos sin wrangler.toml basta un src/index.ts o index.js.",
      input: {
        type: "object",
        properties: {
          projectDir: { type: "string", description: "Ruta absoluta del proyecto (por defecto el directorio actual)." },
          name: { type: "string", description: "Nombre del Worker (por defecto el de wrangler o package.json)." },
          entry: { type: "string", description: "Entrypoint relativo al proyecto (por defecto main de wrangler o src/index.*)." },
          accountId: { type: "string", description: "ID de cuenta (por defecto la cuenta activa)." },
          envVars: {
            type: "object",
            additionalProperties: { type: "string" },
            description: "Variables de entorno adicionales (se fusionan con vars de wrangler.",
          },
          bundle: { type: "boolean", description: "Empaquetar con esbuild (por defecto true)." },
          compatibilityDate: { type: "string", description: "Sobrescribe compatibility_date (YYYY-MM-DD)." },
          compatibilityFlags: { type: "array", items: { type: "string" }, description: "Sobrescribe compatibility_flags." },
          dryRun: { type: "boolean", description: "Solo detecta sin subir nada." },
        },
        additionalProperties: false,
      },
      execute: async (input, context) => {
        try {
          const projectDir = input.projectDir || defaultDir()
          if (!input.dryRun) {
            const detected = detectDeployTarget(projectDir)
            const workerName = sanitizeWorkerName(input.name || detected.worker.name)
            const resources = [`workers:${workerName}`]
            await assertPermission(context, "cloudflare_deploy", resources, resources)
          }
          const result = await deployWorker({ ...input, projectDir })
          return ok(result)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "pages_deploy",
      description:
        "Despliega un sitio estático en Cloudflare Pages mediante Direct Upload por API (crea el proyecto si no existe, calcula hashes BLAKE3, sube assets y crea el deployment). Requiere confirmación de permiso. No soporta functions/ ni _worker.js (solo archivos estáticos; se avisa en warnings). Si el proyecto necesita build, usa build=true o ejecuta el build antes.",
      input: {
        type: "object",
        properties: {
          projectDir: { type: "string", description: "Ruta absoluta del proyecto (por defecto el directorio actual)." },
          projectName: { type: "string", description: "Nombre del proyecto Pages (por defecto el de wrangler/package.json)." },
          outputDir: { type: "string", description: "Directorio de salida relativo al proyecto (por defecto dist/build/out/public o pages_build_output_dir)." },
          branch: { type: "string", description: "Rama de despliegue (por defecto la rama de producción del proyecto)." },
          accountId: { type: "string", description: "ID de cuenta (por defecto la cuenta activa)." },
          build: { type: "boolean", description: "Ejecutar `npm run build` (o buildCommand) antes de subir." },
          buildCommand: { type: "string", description: "Comando de build personalizado (se ejecuta en el proyecto con el shell del sistema)." },
          commitMessage: { type: "string", description: "Mensaje de commit para el deployment." },
          commitHash: { type: "string", description: "Hash de commit para el deployment." },
          dryRun: { type: "boolean", description: "Solo detecta sin subir nada." },
        },
        additionalProperties: false,
      },
      execute: async (input, context) => {
        try {
          const projectDir = input.projectDir || defaultDir()
          if (!input.dryRun) {
            const detected = detectDeployTarget(projectDir)
            const pagesName = sanitizePagesName(input.projectName || input.name || detected.pages.name)
            const resources = [`pages:${pagesName}`]
            await assertPermission(context, "cloudflare_deploy", resources, resources)
          }
          const result = await deployPages({ ...input, projectDir })
          return ok(result)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "deploy",
      description:
        "Despliegue universal: detecta automáticamente si el proyecto es Worker o Pages (o fuerza type='workers'|'pages') y lo publica en Cloudflare con la cuenta activa. Equivale a workers_deploy/pages_deploy según el caso. Requiere confirmación de permiso.",
      input: {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: ["auto", "workers", "pages"],
            description: "Tipo de despliegue (por defecto auto).",
          },
          projectDir: { type: "string", description: "Ruta absoluta del proyecto (por defecto el directorio actual)." },
          name: { type: "string", description: "Nombre del Worker o proyecto Pages." },
          entry: { type: "string", description: "Entrypoint del Worker (relativo al proyecto)." },
          outputDir: { type: "string", description: "Directorio de salida de Pages (relativo al proyecto)." },
          branch: { type: "string", description: "Rama de Pages." },
          accountId: { type: "string", description: "ID de cuenta (por defecto la cuenta activa)." },
          envVars: {
            type: "object",
            additionalProperties: { type: "string" },
            description: "Variables de entorno del Worker.",
          },
          bundle: { type: "boolean", description: "Empaquetar Worker con esbuild (por defecto true)." },
          build: { type: "boolean", description: "Ejecutar build antes de desplegar Pages." },
          buildCommand: { type: "string", description: "Comando de build personalizado para Pages." },
          commitMessage: { type: "string", description: "Mensaje de commit para Pages." },
          commitHash: { type: "string", description: "Hash de commit para Pages." },
          dryRun: { type: "boolean", description: "Solo detecta y simula sin subir nada." },
        },
        additionalProperties: false,
      },
      execute: async (input, context) => {
        try {
          const projectDir = input.projectDir || defaultDir()
          if (!input.dryRun) {
            const detected = detectDeployTarget(projectDir)
            let target = input.type || "auto"
            if (target === "auto") target = detected.type
            if (target === "workers") {
              const name = sanitizeWorkerName(input.name || detected.worker.name)
              const resources = [`workers:${name}`]
              await assertPermission(context, "cloudflare_deploy", resources, resources)
            } else if (target === "pages") {
              const name = sanitizePagesName(input.name || detected.pages.name)
              const resources = [`pages:${name}`]
              await assertPermission(context, "cloudflare_deploy", resources, resources)
            } else {
              throw new Error(
                `No se pudo detectar el tipo de proyecto en ${projectDir}. Usa project_detect o indica type='workers' o 'pages'.`,
              )
            }
          }
          const result = await deployAuto({ ...input, projectDir })
          return ok(result)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: "api_request",
      description:
        "Llama directamente a cualquier endpoint de la API v4 de Cloudflare (https://api.cloudflare.com/client/v4) con las credenciales globales. Sustituye {account_id} por la cuenta activa. GET/HEAD son libres; POST/PUT/PATCH/DELETE requieren confirmación de permiso. Úsala para funciones avanzadas no cubiertas (R2, KV, colas, reglas de página, etc.).",
      input: {
        type: "object",
        properties: {
          method: {
            type: "string",
            enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"],
            description: "Método HTTP (por defecto GET).",
          },
          path: {
            type: "string",
            description: "Ruta relativa a /client/v4, por ejemplo /zones o /accounts/{account_id}/workers/scripts.",
          },
          query: {
            type: "object",
            additionalProperties: { type: "string" },
            description: "Parámetros de query string.",
          },
          body: {
            description: "Cuerpo JSON de la petición (objeto, arreglo o valor JSON).",
          },
          accountId: { type: "string", description: "ID de cuenta para reemplazar {account_id}." },
        },
        required: ["path"],
        additionalProperties: false,
      },
      execute: async (input, context) => {
        try {
          const method = String(input.method || "GET").toUpperCase()
          if (method !== "GET" && method !== "HEAD") {
            const resources = [`${method} ${input.path}`]
            await assertPermission(context, "cloudflare_api_write", resources, resources)
          }
          const result = await rawApiRequest({
            method,
            path: input.path,
            query: input.query,
            body: input.body,
            accountId: input.accountId,
          })
          return ok(result)
        } catch (error) {
          return fail(error)
        }
      },
    },
  ]
}

function commandTools(ctx) {
  async function reply(sessionID, prompt, delivery, text, forcePrompt = false) {
    if (!forcePrompt) {
      try {
        await ctx.session.synthetic({ sessionID, text })
        return
      } catch {
        // fall back to a prompt message if synthetic messages are unavailable
      }
    }
    await ctx.session.prompt({ ...prompt, sessionID, text, delivery })
  }
  return [
    {
      name: "cloudflare-estado",
      description: "Muestra el estado de la conexión global de Cloudflare (OAuth MCP/API Token, cuenta, credenciales y verificación).",
      execute: async ({ sessionID, prompt, delivery }) => {
        let text
        try {
          await syncMcpAuth(ctx, { onEmpty: "keep" })
          const status = await statusCloudflare({ verify: true })
          status.mcp = await getMcpState(ctx)
          text = cmdAuthStatusText(status)
        } catch (error) {
          text = `❌ Error consultando Cloudflare: ${error?.message || error}`
        }
        await reply(sessionID, prompt, delivery, text)
      },
    },
    {
      name: "cloudflare-conectar",
      description: "Conecta tu cuenta de Cloudflare con OAuth MCP (pantalla oficial de Cloudflare) o con API Token/Global Key de respaldo.",
      execute: async ({ sessionID, prompt, delivery }) => {
        let text
        try {
          await syncMcpAuth(ctx, { onEmpty: "keep" })
          const mcp = await getMcpState(ctx)
          const status = await statusCloudflare({ verify: true })
          status.mcp = mcp
          if (status.connected && status.verification && !status.verificationError) {
            text = `✅ Cloudflare ya está conectado.\n\n${cmdAuthStatusText(status)}`
          } else if (getEnvAuth()) {
            const env = getEnvAuth()
            const result = await connectCloudflare({
              authType: env.authType,
              apiToken: env.apiToken,
              email: env.email,
              globalApiKey: env.globalApiKey,
              accountId: env.accountId,
            })
            text = [
              "✅ Credenciales detectadas en variables de entorno: verificadas y guardadas globalmente.",
              `Autenticación: ${fmtAuthType(result.auth.authType)}`,
              result.selectedAccount
                ? `Cuenta activa: ${result.selectedAccount.name || "(sin nombre)"} (${result.selectedAccount.id})`
                : "Cuenta activa: ninguna (hay varias; ejecuta `opencode-cloudflare configurar`).",
              ...(result.warnings || []).map((w) => `⚠️ ${w}`),
            ].join("\n")
          } else {
            text = [
              "🔐 Para conectar Cloudflare de forma segura:",
              "",
              `Opción A — OAuth MCP (recomendado):`,
              `  Abre el diálogo Conectar/Integraciones → ${MCP_SERVER_NAME} → OAuth y pulsa conectar.`,
              "  Se abrirá la pantalla oficial de Cloudflare «Authorize application / Grant access to Cloudflare API»;",
              "  elige «Full access» y autoriza. El servidor MCP y el plugin quedan conectados automáticamente.",
              status.mcp ? `  Estado MCP actual: ${status.mcp.status}` : null,
              "",
              "Opción B — API Token / Global Key (interfaz de OpenCode):",
              "  Abre Conectar/Integraciones → Cloudflare, pulsa «Abrir» para ir al panel de Cloudflare con los permisos ya seleccionados; crea el token, cópialo, vuelve y completa el formulario.",
              "",
              "Opción C — Terminal:",
              "  1. Abre la terminal de OpenCode (o escribe `!opencode-cloudflare conectar` en el prompt).",
              "  2. Ejecuta: opencode-cloudflare conectar",
              "  3. Elige API Token o Global API Key + email y pega la credencial; la entrada no se muestra.",
              "  4. Si tienes varias cuentas, selecciona la activa cuando te lo pida.",
              "",
              "La configuración se guarda globalmente en ~/.config/opencode/cloudflare/auth.json (permisos 0600) y sirve para todos los proyectos.",
              "",
              "Alternativa: exporta CLOUDFLARE_API_TOKEN (o CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY) y vuelve a ejecutar /cloudflare-conectar.",
              "",
              "No pegues tu token en el chat: quedaría guardado en el historial de la conversación.",
            ]
              .filter((line) => line !== null)
              .join("\n")
          }
        } catch (error) {
          text = `❌ No se pudo conectar: ${error?.message || error}`
        }
        await reply(sessionID, prompt, delivery, text)
      },
    },
    {
      name: "cloudflare-configurar",
      description: "Configura la cuenta activa de Cloudflare (o muestra cómo reconectar credenciales).",
      execute: async ({ sessionID, prompt, delivery }) => {
        let text
        try {
          await syncMcpAuth(ctx, { onEmpty: "keep" })
          const stored = loadStoredAuth()
          if (!stored) {
            const status = await statusCloudflare({ verify: false })
            text = `No hay credenciales guardadas globalmente.\n\n${cmdAuthStatusText(status)}`
          } else {
            const accounts = await listAccounts(stored)
            if (!accounts.length) {
              text = "No se encontraron cuentas accesibles con las credenciales guardadas."
            } else if (accounts.length === 1) {
              const sel = await selectAccount(accounts[0].id)
              text = `✅ Cuenta activa configurada: ${sel.selectedAccount.name || "(sin nombre)"} (${sel.selectedAccount.id}).`
            } else {
              const lines = accounts.map((acc) => {
                const mark = stored.accountId === acc.id ? "*" : "-"
                return `  ${mark} ${acc.name} (${acc.id})`
              })
              text = [
                "Cuentas de Cloudflare disponibles:",
                ...lines,
                "",
                "Cuenta activa: " + (stored.accountName ? `${stored.accountName} (${stored.accountId})` : stored.accountId || "ninguna"),
                "",
                "Para cambiar de cuenta ejecuta en la terminal:",
                "  opencode-cloudflare configurar --cuenta <id|nombre>",
                "O pídeme en el chat: «selecciona la cuenta <nombre> de Cloudflare» y usaré la herramienta cloudflare_account_select.",
                "Para actualizar credenciales: opencode-cloudflare conectar",
              ].join("\n")
            }
          }
        } catch (error) {
          text = `❌ Error configurando Cloudflare: ${error?.message || error}`
        }
        await reply(sessionID, prompt, delivery, text, true)
      },
    },
    {
      name: "cloudflare-desconectar",
      description: "Elimina las credenciales globales guardadas de Cloudflare.",
      execute: async ({ sessionID, prompt, delivery }) => {
        let text
        try {
          const result = disconnectCloudflare()
          const lines = [`✅ ${result.message}`, `Archivo: ${authFilePath()}`]
          if (result.stillConnectedViaEnv) {
            lines.push("⚠️ Aún hay credenciales activas en variables de entorno (CLOUDFLARE_API_TOKEN o CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY).")
          }
          const keyActive = await hasActiveCloudflareConnection(ctx)
          const mcpActive = await hasActiveMcpConnection(ctx)
          if (keyActive || mcpActive) {
            const names = [mcpActive ? `"${MCP_SERVER_NAME}" (OAuth MCP)` : null, keyActive ? '"Cloudflare" (API Token/Global Key)' : null]
              .filter(Boolean)
              .join(" y ")
            lines.push(
              `⚠️ También hay una credencial activa en la configuración de integraciones de OpenCode: ${names}. Desconéctala desde el diálogo Conectar/Integraciones para que no se vuelva a importar.`,
            )
          }
          text = lines.join("\n")
        } catch (error) {
          text = `❌ Error desconectando Cloudflare: ${error?.message || error}`
        }
        await reply(sessionID, prompt, delivery, text)
      },
    },
  ]
}

export default Plugin.define({
  id: "cloudflare",
  async setup(ctx) {
    console.log(`[cloudflare] loaded in OpenCode ${ctx.app?.version || "?"}`)
    await registerCloudflareIntegration(ctx)
    await registerCloudflareMcp(ctx)
    const synced = await syncCloudflareAuthFromOpenCode(ctx, { onEmpty: "keep" })
    if (synced.status === "synced") console.log("[cloudflare] credencial activa importada desde OpenCode")
    const syncedMcp = await syncMcpAuth(ctx, { onEmpty: "keep" })
    if (syncedMcp.status === "synced") console.log("[cloudflare] sesión OAuth MCP importada desde OpenCode")
    const stopWatchingCredentials = watchCloudflareCredentials(ctx)
    const stopWatchingMcp = watchMcpCredentials(ctx)
    const tools = buildContextTools(ctx)
    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: NAMESPACE,
        description: "Cloudflare global: autenticación, cuentas, zonas, DNS, Workers, Pages y despliegues.",
      })
      for (const tool of tools) {
        editor.add({
          name: tool.name,
          description: tool.description,
          input: tool.input,
          options: { namespace: NAMESPACE, codemode: true },
          execute: tool.execute,
        })
      }
    })
    const commands = commandTools(ctx)
    await ctx.command.transform((editor) => {
      for (const command of commands) editor.add(command)
    })
    return () => {
      stopWatchingCredentials()
      stopWatchingMcp()
    }
  },
})
