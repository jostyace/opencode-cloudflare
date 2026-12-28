#!/usr/bin/env node
import { createInterface } from "node:readline/promises"
import { stdin, stdout } from "node:process"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import {
  authFilePath,
  configDir,
  deleteStoredAuth,
  getEnvAuth,
  loadStoredAuth,
  publicAuthInfo,
  resolveAuth,
} from "./lib/auth.mjs"
import {
  connectCloudflare,
  disconnectCloudflare,
  listAccounts,
  selectAccount,
  statusCloudflare,
} from "./lib/api.mjs"
import { deployAuto, detectDeployTarget } from "./lib/deploy.mjs"

const VERSION = "2.1.0"
const HERE = dirname(fileURLToPath(import.meta.url))

const HELP = `opencode-cloudflare ${VERSION} — Cloudflare global para OpenCode

Uso:
  opencode-cloudflare <comando> [opciones]

Autenticación recomendada (OAuth MCP):
  En OpenCode abre Conectar/Integraciones → cloudflare-api → OAuth y autoriza
  en la pantalla oficial de Cloudflare (elige «Full access»). La sesión se
  sincroniza con auth.json y este CLI puede seguir usándola.

Comandos:
  conectar | connect       Verifica y guarda credenciales API Token/Global Key (entrada oculta)
  configurar | configure   Selecciona la cuenta activa (o actualiza credenciales)
  estado | status          Muestra el estado de la conexión y las cuentas
  desconectar | disconnect Elimina las credenciales guardadas
  deploy                   Despliega el proyecto actual en Workers o Pages
  ruta | path              Muestra dónde se guardan las credenciales
  ayuda | help             Muestra esta ayuda
  version                  Muestra la versión

También puedes conectar y desconectar desde la interfaz de OpenCode:
  Diálogo Conectar/Integraciones → Servicios → Cloudflare.
  El botón «Abrir» lleva al panel de Cloudflare con los permisos preconfigurados
  y la credencial se sincroniza automáticamente con este CLI.

Opciones de conectar:
  --tipo <api_token|global_key>   Tipo de autenticación
  --token <token>                 API Token (mejor usa la entrada interactiva o --token-stdin)
  --token-stdin                   Lee el API Token desde la entrada estándar
  --email <email>                 Email de la cuenta (para Global API Key)
  --key <global_api_key>          Global API Key (mejor usa la entrada interactiva o --key-stdin)
  --key-stdin                     Lee la Global API Key desde la entrada estándar
  --cuenta <id|nombre>            Cuenta a seleccionar

Opciones de configurar:
  --cuenta <id|nombre>            Cuenta a seleccionar
  (o las mismas opciones de credenciales de "conectar" para reconectar)

Opciones generales:
  --json                          Salida en JSON
  --no-verify                     No verificar contra la API en "estado"

Variables de entorno (respaldo si no hay archivo guardado):
  CLOUDFLARE_API_TOKEN
  CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY
  CLOUDFLARE_ACCOUNT_ID
  OPENCODE_CLOUDFLARE_CONFIG_DIR (cambia la carpeta de credenciales)

Opciones de deploy:
  --tipo <auto|workers|pages>     Fuerza el tipo de despliegue
  --proyecto <dir>                Directorio del proyecto (por defecto: cwd)
  --nombre <nombre>               Nombre del Worker/Pages
  --entry <archivo>               Entrypoint del Worker
  --salida <dir>                  Directorio de salida estático de Pages
  --rama <branch>                 Rama de despliegue Pages
  --cuenta <id>                   Cuenta de Cloudflare
  --build                         Ejecuta el build antes de desplegar Pages (npm run build)
  --env KEY=VALUE                 Variable de entorno del Worker (repetible)
  --dry-run                       Solo muestra lo que se desplegaría
  --json                          Salida en JSON

Ejemplos:
  opencode-cloudflare conectar
  opencode-cloudflare estado
  opencode-cloudflare configurar
  opencode-cloudflare deploy --tipo pages --build
  opencode-cloudflare desconectar
`

function parseArgs(argv) {
  const args = { _: [], env: [] }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!token.startsWith("--")) {
      args._.push(token)
      continue
    }
    const eq = token.indexOf("=")
    let key
    let value
    if (eq > 2) {
      key = token.slice(2, eq)
      value = token.slice(eq + 1)
    } else {
      key = token.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith("--")) {
        value = next
        i++
      } else {
        value = true
      }
    }
    if (key === "env") {
      if (value === true) throw new Error("--env requiere KEY=VALUE")
      args.env.push(value)
    } else {
      args[key] = value
    }
  }
  return args
}

function flag(args, name) {
  return args[name] === true
}

function strArg(args, name) {
  const v = args[name]
  return typeof v === "string" && v.length ? v : undefined
}

function out(text) {
  stdout.write(`${text}\n`)
}

async function ask(question) {
  const rl = createInterface({ input: stdin, output: stdout })
  try {
    return (await rl.question(question)).trim()
  } finally {
    rl.close()
  }
}

async function askHidden(question) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
    throw new Error(
      "La entrada oculta requiere una terminal interactiva (TTY). Usa --token-stdin / --key-stdin o ejecuta el comando en una terminal.",
    )
  }
  stdout.write(question)
  stdin.setRawMode(true)
  stdin.resume()
  stdin.setEncoding("utf8")
  return new Promise((resolve, reject) => {
    let value = ""
    const cleanup = () => {
      stdin.removeListener("data", onData)
      try {
        stdin.setRawMode(false)
      } catch {}
      stdin.pause()
    }
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\u0003") {
          cleanup()
          stdout.write("\n")
          reject(new Error("Cancelado por el usuario."))
          return
        }
        if (ch === "\r" || ch === "\n") {
          cleanup()
          stdout.write("\n")
          resolve(value.trim())
          return
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length) {
            value = value.slice(0, -1)
            stdout.write("\b \b")
          }
          continue
        }
        if (ch >= " ") {
          value += ch
          stdout.write("*")
        }
      }
    }
    stdin.on("data", onData)
  })
}

async function readStdinLine() {
  const chunks = []
  for await (const chunk of stdin) chunks.push(chunk)
  const text = Buffer.concat(chunks.map((c) => (typeof c === "string" ? Buffer.from(c) : c))).toString("utf8")
  return text.split(/\r?\n/)[0].trim()
}

function printJson(value) {
  out(JSON.stringify(value, null, 2))
}

function fmtAuthType(authType) {
  if (authType === "global_key") return "Global API Key + email"
  if (authType === "oauth") return "OAuth MCP (Cloudflare API MCP)"
  return "API Token"
}

function fmtSource(source) {
  if (source === "env") return "variables de entorno"
  if (source === "stored") return "archivo global guardado"
  return source || "desconocido"
}

function maskEmail(email) {
  if (!email) return ""
  const [user, domain] = String(email).split("@")
  if (!domain) return email
  const head = user.slice(0, 2)
  return `${head}${"•".repeat(Math.max(1, user.length - 2))}@${domain}`
}

function printStatusText(status) {
  if (!status.connected) {
    out("Cloudflare: NO conectado")
    out('')
    out("Para conectar puedes usar la interfaz de OpenCode:")
    out("  OAuth MCP (recomendado): Conectar/Integraciones → cloudflare-api → OAuth")
    out("  (se abre la pantalla oficial de Cloudflare; elige «Full access»).")
    out("  API Token / Global Key: Conectar/Integraciones → Cloudflare → «Abrir».")
    out("O ejecutar en una terminal: opencode-cloudflare conectar")
    out("")
    out("También puedes definir CLOUDFLARE_API_TOKEN (o CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY).")
    return
  }
  const auth = status.auth || {}
  out("Cloudflare: conectado")
  out(`  Autenticación: ${fmtAuthType(auth.authType)} (${auth.source === "oauth" || auth.authType === "oauth" ? "OpenCode MCP OAuth" : fmtSource(auth.source)})`)
  if (auth.authType === "oauth") {
    const cred = auth.credential || {}
    out(`  Sesión OAuth: ${cred.accessToken || "(oculta)"}`)
    if (cred.expiresAt) out(`  Expira: ${new Date(cred.expiresAt).toISOString()}`)
    if (cred.scopeCount) out(`  Permisos: ${cred.scopeCount} scopes${cred.fullAccess ? " (Full access)" : ""}`)
    if (cred.email) out(`  Email: ${maskEmail(cred.email)}`)
  } else if (auth.authType === "api_token") {
    out(`  Token: ${auth.credential}`)
  } else {
    const cred = auth.credential || {}
    out(`  Email: ${maskEmail(cred.email)}`)
    out(`  Global API Key: ${cred.globalApiKey || "(oculta)"}`)
  }
  out(`  Archivo de credenciales: ${auth.configFile || authFilePath()}`)
  if (auth.connectedAt) out(`  Conectado desde: ${auth.connectedAt}`)
  if (auth.note) out(`  Nota: ${auth.note}`)
  if (status.verification) {
    const v = status.verification
    const extra = v.expiresOn ? `, expira ${v.expiresOn}` : v.email ? `, ${v.email}` : ""
    out(`  Verificación: OK (${v.status}${extra})`)
  } else if (status.verificationError) {
    out(`  Verificación: ERROR — ${status.verificationError}`)
  }
  if (status.selectedAccount) {
    const acc = status.selectedAccount
    out(`  Cuenta activa: ${acc.name || "(sin nombre)"} (${acc.id})`)
  } else {
    out("  Cuenta activa: (ninguna seleccionada)")
  }
  if (Array.isArray(status.accounts)) {
    if (status.accounts.length) {
      out(`  Cuentas accesibles (${status.accounts.length}):`)
      for (const acc of status.accounts) {
        const mark = status.selectedAccount?.id === acc.id ? "*" : " "
        out(`    ${mark} ${acc.name} (${acc.id})`)
      }
      if (!status.selectedAccount) out('  Selecciona una con: opencode-cloudflare configurar --cuenta <id|nombre>')
    }
  } else if (status.accounts?.error) {
    out(`  No se pudieron listar las cuentas: ${status.accounts.error}`)
  }
}

function hasCredentialFlags(args) {
  return Boolean(
    strArg(args, "token") ||
      strArg(args, "email") ||
      strArg(args, "key") ||
      strArg(args, "global-key") ||
      flag(args, "token-stdin") ||
      flag(args, "key-stdin") ||
      strArg(args, "tipo") ||
      args.tipo === "api_token" ||
      args.tipo === "global_key",
  )
}

async function chooseAccountInteractive(accounts, selectedId) {
  if (!accounts.length) return undefined
  out("Cuentas de Cloudflare:")
  accounts.forEach((acc, i) => {
    const mark = acc.id === selectedId ? " (activa)" : ""
    out(`  ${i + 1}) ${acc.name} (${acc.id})${mark}`)
  })
  const answer = await ask("Elige el número de cuenta [1]: ")
  if (!answer) return accounts[0]
  const idx = Number(answer)
  if (!Number.isInteger(idx) || idx < 1 || idx > accounts.length) {
    throw new Error("Selección de cuenta inválida.")
  }
  return accounts[idx - 1]
}

async function cmdConnect(args) {
  let authType = strArg(args, "tipo") || strArg(args, "type")
  if (authType && authType !== "api_token" && authType !== "global_key") {
    throw new Error('El tipo debe ser "api_token" o "global_key".')
  }
  let apiToken = strArg(args, "token")
  if (flag(args, "token-stdin")) apiToken = await readStdinLine()
  let email = strArg(args, "email")
  let globalKey = strArg(args, "key") || strArg(args, "global-key")
  if (flag(args, "key-stdin")) globalKey = await readStdinLine()

  if (!authType) {
    if (apiToken) authType = "api_token"
    else if (email || globalKey) authType = "global_key"
    else {
      const env = getEnvAuth()
      if (env && stdin.isTTY) {
        const envLabel = env.authType === "api_token" ? "CLOUDFLARE_API_TOKEN" : "CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY"
        const useEnv = await ask(`Se detectaron credenciales en ${envLabel}. ¿Usarlas y guardarlas? [S/n]: `)
        if (!useEnv || /^s/i.test(useEnv)) {
          authType = env.authType
          if (env.authType === "api_token") apiToken = env.apiToken
          else {
            email = env.email
            globalKey = env.globalApiKey
          }
        }
      }
    }
  }
  if (!authType) {
    if (!stdin.isTTY) {
      throw new Error(
        "No hay credenciales en los argumentos ni en variables de entorno. " +
          "En una terminal ejecuta: opencode-cloudflare conectar",
      )
    }
    out("¿Cómo quieres autenticarte en Cloudflare?")
    out("  (Recomendado: OAuth MCP desde la interfaz de OpenCode → Conectar/Integraciones → cloudflare-api)")
    out("  1) API Token")
    out("  2) Global API Key + email")
    const choice = (await ask("Elige 1 o 2 [1]: ")) || "1"
    authType = choice === "2" ? "global_key" : "api_token"
  }
  if (authType === "api_token") {
    if (!apiToken) {
      if (!stdin.isTTY) throw new Error("Falta el API Token (usa --token-stdin en modo no interactivo).")
      apiToken = await askHidden("Pega tu API Token de Cloudflare (no se mostrará): ")
    }
    if (!apiToken) throw new Error("El API Token no puede estar vacío.")
  } else {
    if (!email) {
      if (!stdin.isTTY) throw new Error("Falta el email (--email).")
      email = await ask("Email de tu cuenta de Cloudflare: ")
    }
    if (!globalKey) {
      if (!stdin.isTTY) throw new Error("Falta la Global API Key (usa --key-stdin en modo no interactivo).")
      globalKey = await askHidden("Pega tu Global API Key de Cloudflare (no se mostrará): ")
    }
    if (!email || !globalKey) throw new Error("El email y la Global API Key son obligatorios.")
  }
  const result = await connectCloudflare({ authType, apiToken, email, globalApiKey: globalKey })
  let selected = result.selectedAccount
  let cuenta = strArg(args, "cuenta") || strArg(args, "account")
  if (cuenta) {
    const sel = await selectAccount(cuenta)
    selected = sel.selectedAccount
    result.auth = sel.auth
  } else if (!selected && result.accounts?.length > 1 && stdin.isTTY) {
    const picked = await chooseAccountInteractive(result.accounts, null)
    if (picked) {
      const sel = await selectAccount(picked.id)
      selected = sel.selectedAccount
      result.auth = sel.auth
    }
  }
  if (flag(args, "json")) {
    printJson({ ...result, selectedAccount: selected })
    return
  }
  out("✅ Cloudflare conectado correctamente.")
  out(`  Autenticación: ${fmtAuthType(result.auth.authType)}`)
  out(`  Guardado en: ${result.auth.configFile}`)
  if (selected) out(`  Cuenta activa: ${selected.name || "(sin nombre)"} (${selected.id})`)
  if (Array.isArray(result.accounts) && result.accounts.length) {
    out(`  Cuentas accesibles: ${result.accounts.length}`)
    if (!selected && result.accounts.length > 1) {
      out("  Hay varias cuentas. Selecciona una con: opencode-cloudflare configurar")
      for (const acc of result.accounts) out(`    - ${acc.name} (${acc.id})`)
    }
  }
  for (const warning of result.warnings || []) out(`  ⚠️  ${warning}`)
}

async function cmdConfigure(args) {
  if (hasCredentialFlags(args)) {
    await cmdConnect(args)
    return
  }
  const stored = loadStoredAuth()
  if (!stored) {
    if (getEnvAuth()) {
      out("La conexión actual viene de variables de entorno. Para guardar credenciales globales ejecuta:")
      out("  opencode-cloudflare conectar")
      return
    }
    throw new Error('No hay una cuenta de Cloudflare conectada. Ejecuta "opencode-cloudflare conectar".')
  }
  const accounts = await listAccounts(stored)
  let targetId = strArg(args, "cuenta") || strArg(args, "account")
  if (!targetId) {
    if (!accounts.length) throw new Error("No se encontraron cuentas accesibles con estas credenciales.")
    if (accounts.length === 1) {
      targetId = accounts[0].id
    } else if (stdin.isTTY) {
      const picked = await chooseAccountInteractive(accounts, stored.accountId)
      targetId = picked.id
    } else {
      throw new Error(
        "Hay varias cuentas. Usa --cuenta <id|nombre>. Cuentas:\n" +
          accounts.map((a) => `  - ${a.name} (${a.id})`).join("\n"),
      )
    }
  }
  const result = await selectAccount(targetId)
  if (flag(args, "json")) {
    printJson(result)
    return
  }
  out(`✅ Cuenta activa: ${result.selectedAccount.name || "(sin nombre)"} (${result.selectedAccount.id})`)
  out(`  Guardado en: ${result.auth.configFile}`)
}

async function cmdStatus(args) {
  const status = await statusCloudflare({ verify: !flag(args, "no-verify") })
  if (flag(args, "json")) {
    printJson(status)
    return
  }
  printStatusText(status)
}

async function cmdDisconnect(args) {
  const result = disconnectCloudflare()
  if (flag(args, "json")) {
    printJson(result)
    return
  }
  out(`✅ ${result.message}`)
  if (result.stillConnectedViaEnv) {
    out("⚠️  Aún hay credenciales activas en variables de entorno (CLOUDFLARE_API_TOKEN o CLOUDFLARE_EMAIL + CLOUDFLARE_GLOBAL_API_KEY).")
  }
  out("  Si conectaste desde la interfaz de OpenCode, desconecta también allí la integración (cloudflare-api OAuth MCP o Cloudflare) para que no se vuelva a importar.")
  out(`  Credenciales guardadas en: ${authFilePath()}`)
}

function envVarsFromArgs(args) {
  const vars = {}
  for (const item of args.env || []) {
    const eq = item.indexOf("=")
    if (eq <= 0) throw new Error(`--env inválido: "${item}". Usa KEY=VALUE.`)
    vars[item.slice(0, eq)] = item.slice(eq + 1)
  }
  return vars
}

async function cmdDeploy(args) {
  const options = {
    type: strArg(args, "tipo") || "auto",
    projectDir: strArg(args, "proyecto") || strArg(args, "project") || process.cwd(),
    name: strArg(args, "nombre") || strArg(args, "name"),
    projectName: strArg(args, "nombre") || strArg(args, "name"),
    entry: strArg(args, "entry"),
    outputDir: strArg(args, "salida") || strArg(args, "output"),
    branch: strArg(args, "rama") || strArg(args, "branch"),
    accountId: strArg(args, "cuenta") || strArg(args, "account"),
    build: flag(args, "build"),
    buildCommand: strArg(args, "build-command"),
    dryRun: flag(args, "dry-run"),
    envVars: envVarsFromArgs(args),
  }
  if (flag(args, "json") && flag(args, "dry-run")) {
    printJson(detectDeployTarget(options.projectDir))
    return
  }
  const result = await deployAuto(options)
  if (flag(args, "json")) {
    printJson(result)
    return
  }
  if (result.dryRun) {
    out("Simulación de despliegue (dry-run):")
    printJson(result)
    return
  }
  if (result.type === "worker") {
    out(`✅ Worker desplegado: ${result.scriptName}`)
    if (result.url) out(`  URL: ${result.url}`)
    out(`  Entry: ${result.entry} (${result.moduleBytes} bytes${result.bundled ? ", empaquetado" : ""})`)
    if (result.bindings?.length) {
      out(`  Bindings: ${result.bindings.map((b) => `${b.name}(${b.type})`).join(", ")}`)
    }
    if (result.subdomainNote) out(`  Nota: ${result.subdomainNote}`)
  } else {
    out(`✅ Sitio Pages desplegado: ${result.projectName}`)
    if (result.deployment?.url) out(`  URL: ${result.deployment.url}`)
    out(`  Archivos: ${result.files} (subidos ${result.uploadedAssets}, ya existentes ${result.skippedAssets})`)
    if (result.branch) out(`  Rama: ${result.branch}`)
    if (result.deployment?.id) out(`  Deployment: ${result.deployment.id}`)
  }
  for (const warning of result.warnings || []) out(`  ⚠️  ${warning}`)
}

async function main() {
  const argv = process.argv.slice(2)
  if (argv.includes("--version") || argv[0] === "version") {
    out(`opencode-cloudflare ${VERSION}`)
    return
  }
  if (!argv.length || argv.includes("--help") || argv.includes("-h") || ["ayuda", "help"].includes(argv[0])) {
    out(HELP)
    return
  }
  const args = parseArgs(argv)
  const cmd = args._[0] || "ayuda"
  switch (cmd) {
    case "conectar":
    case "connect":
      await cmdConnect(args)
      break
    case "configurar":
    case "configure":
      await cmdConfigure(args)
      break
    case "estado":
    case "status":
      await cmdStatus(args)
      break
    case "desconectar":
    case "disconnect":
      await cmdDisconnect(args)
      break
    case "deploy":
    case "desplegar":
      await cmdDeploy(args)
      break
    case "ruta":
    case "path":
      out(flag(args, "json") ? JSON.stringify({ configDir: configDir(), authFile: authFilePath() }) : `Config: ${configDir()}\nCredenciales: ${authFilePath()}`)
      break
    default:
      throw new Error(`Comando desconocido: "${cmd}". Ejecuta "opencode-cloudflare ayuda".`)
  }
}

main().catch((error) => {
  const message = error?.message || String(error)
  if (process.argv.includes("--json")) {
    printJson({ ok: false, error: message, code: error?.status || undefined })
  } else {
    process.stderr.write(`❌ ${message}\n`)
  }
  process.exitCode = 1
})
