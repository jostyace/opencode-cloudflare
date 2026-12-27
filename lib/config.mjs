import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { basename, extname, join, resolve } from "node:path"
import { parse as parseToml } from "../vendor/toml.mjs"

export const WRANGLER_FILES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"]

export function stripJsonComments(input) {
  let out = ""
  let inString = false
  let quote = ""
  let escaped = false
  let lineComment = false
  let blockComment = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    const next = input[i + 1]
    if (lineComment) {
      if (ch === "\n" || ch === "\r") {
        lineComment = false
        out += ch
      }
      continue
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false
        i++
      } else if (ch === "\n" || ch === "\r") {
        out += ch
      }
      continue
    }
    if (inString) {
      out += ch
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === quote) {
        inString = false
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      inString = true
      quote = ch
      out += ch
      continue
    }
    if (ch === "/" && next === "/") {
      lineComment = true
      i++
      continue
    }
    if (ch === "/" && next === "*") {
      blockComment = true
      i++
      continue
    }
    out += ch
  }
  return out.replace(/,\s*([}\]])/g, "$1")
}

export function parseJsonc(text) {
  const withoutBom = text.replace(/^\uFEFF/, "")
  return JSON.parse(stripJsonComments(withoutBom))
}

export function loadWranglerConfig(projectDir) {
  for (const name of WRANGLER_FILES) {
    const file = join(projectDir, name)
    if (!existsSync(file)) continue
    const raw = readFileSync(file, "utf8")
    let config
    if (name.endsWith(".toml")) {
      config = parseToml(raw)
    } else {
      config = parseJsonc(raw)
    }
    return { path: file, name, format: name.endsWith(".toml") ? "toml" : "jsonc", config: config || {} }
  }
  return null
}

export function readPackageJson(projectDir) {
  const file = join(projectDir, "package.json")
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return null
  }
}

export function todayDate() {
  return new Date().toISOString().slice(0, 10)
}

export function sanitizeWorkerName(name) {
  const cleaned = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
  return cleaned || "worker"
}

export function sanitizePagesName(name) {
  let cleaned = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 58)
  if (!/^[a-z0-9]/.test(cleaned)) cleaned = `site-${cleaned}`.replace(/-+$/g, "")
  return cleaned.slice(0, 58) || "site"
}

const WORKER_ENTRY_CANDIDATES = [
  "src/index.ts",
  "src/index.tsx",
  "src/index.js",
  "src/index.jsx",
  "src/index.mjs",
  "src/index.mts",
  "src/worker.ts",
  "src/worker.js",
  "src/worker.mjs",
  "src/server.ts",
  "src/server.js",
  "index.ts",
  "index.tsx",
  "index.js",
  "index.jsx",
  "index.mjs",
  "worker.ts",
  "worker.js",
  "worker.mjs",
  "server.ts",
  "server.js",
  "_worker.js",
]

const PAGE_OUTPUT_CANDIDATES = ["dist", "build", "out", ".output/public", "public"]

function looksLikePagesOutput(dir) {
  if (!existsSync(dir)) return false
  try {
    if (!statSync(dir).isDirectory()) return false
    return existsSync(join(dir, "index.html"))
  } catch {
    return false
  }
}

export function findWorkerEntry(projectDir, config) {
  if (config?.main && typeof config.main === "string") {
    const mainPath = resolve(projectDir, config.main)
    if (existsSync(mainPath)) return mainPath
  }
  for (const rel of WORKER_ENTRY_CANDIDATES) {
    const full = join(projectDir, rel)
    if (existsSync(full) && statSync(full).isFile()) return full
  }
  return null
}

export function findPagesOutputDir(projectDir, config) {
  if (config?.pages_build_output_dir && typeof config.pages_build_output_dir === "string") {
    const dir = resolve(projectDir, config.pages_build_output_dir)
    if (existsSync(dir)) return dir
  }
  for (const rel of PAGE_OUTPUT_CANDIDATES) {
    const dir = join(projectDir, rel)
    if (looksLikePagesOutput(dir)) return dir
  }
  return null
}

export function detectProject(projectDir) {
  const pkg = readPackageJson(projectDir)
  const wrangler = loadWranglerConfig(projectDir)
  const config = wrangler?.config || null
  const workerEntry = findWorkerEntry(projectDir, config)
  let pagesOutputDir = findPagesOutputDir(projectDir, config)
  const hasPagesConfig = Boolean(
    config && (config.pages_build_output_dir || config.pages_build_output_dir === ""),
  )
  let type = "unknown"
  if (hasPagesConfig) type = "pages"
  else if (wrangler) type = "workers"
  else if (workerEntry) type = "workers"
  else if (pagesOutputDir) type = "pages"
  else if (pkg?.scripts?.build) type = "pages"
  else if (existsSync(join(projectDir, "functions"))) type = "pages"
  else if (existsSync(join(projectDir, "index.html"))) {
    type = "pages"
    pagesOutputDir = projectDir
  }
  const rawName = config?.name || pkg?.name || basename(projectDir)
  return {
    projectDir,
    type,
    wrangler,
    config,
    packageJson: pkg,
    workerEntry,
    pagesOutputDir,
    rawName,
    workerName: sanitizeWorkerName(rawName),
    pagesName: sanitizePagesName(rawName),
    hasFunctionsDir: existsSync(join(projectDir, "functions")),
  }
}

export function buildWorkerMetadata(config, envVars = {}) {
  const warnings = []
  const bindings = []
  const seen = new Set()
  const pushBinding = (binding) => {
    if (!binding || !binding.name) return
    if (seen.has(binding.name)) {
      const index = bindings.findIndex((b) => b.name === binding.name)
      if (index >= 0) bindings.splice(index, 1)
    }
    seen.add(binding.name)
    bindings.push(binding)
  }

  const cfg = config || {}
  if (cfg.vars && typeof cfg.vars === "object") {
    for (const [name, value] of Object.entries(cfg.vars)) {
      if (value === null || value === undefined) continue
      pushBinding({ type: "plain_text", name, text: typeof value === "string" ? value : JSON.stringify(value) })
    }
  }
  if (Array.isArray(cfg.kv_namespaces)) {
    for (const item of cfg.kv_namespaces) {
      if (!item?.binding || !item?.id) continue
      pushBinding({ type: "kv_namespace", name: item.binding, namespace_id: item.id })
    }
  }
  if (Array.isArray(cfg.d1_databases)) {
    for (const item of cfg.d1_databases) {
      if (!item?.binding || !item?.database_id) continue
      pushBinding({ type: "d1", name: item.binding, id: item.database_id })
    }
  }
  if (Array.isArray(cfg.r2_buckets)) {
    for (const item of cfg.r2_buckets) {
      if (!item?.binding || !item?.bucket_name) continue
      pushBinding({ type: "r2_bucket", name: item.binding, bucket_name: item.bucket_name })
    }
  }
  if (cfg.ai?.binding) pushBinding({ type: "ai", name: cfg.ai.binding })
  if (cfg.browser?.binding) pushBinding({ type: "browser", name: cfg.browser.binding })
  if (Array.isArray(cfg.services)) {
    for (const item of cfg.services) {
      if (!item?.binding || !item?.service) continue
      pushBinding({
        type: "service",
        name: item.binding,
        service: item.service,
        ...(item.environment ? { environment: item.environment } : {}),
      })
    }
  }
  if (Array.isArray(cfg.queues?.producers)) {
    for (const item of cfg.queues.producers) {
      if (!item?.binding || !item?.queue) continue
      pushBinding({ type: "queue", name: item.binding, queue: item.queue })
    }
  }
  if (Array.isArray(cfg.analytics_engine_datasets)) {
    for (const item of cfg.analytics_engine_datasets) {
      if (!item?.binding) continue
      pushBinding({
        type: "analytics_engine",
        name: item.binding,
        ...(item.dataset ? { dataset: item.dataset } : {}),
      })
    }
  }
  if (Array.isArray(cfg.vectorize)) {
    for (const item of cfg.vectorize) {
      if (!item?.binding || !item?.index_name) continue
      pushBinding({ type: "vectorize", name: item.binding, index_name: item.index_name })
    }
  }
  if (Array.isArray(cfg.hyperdrive)) {
    for (const item of cfg.hyperdrive) {
      if (!item?.binding || !item?.id) continue
      pushBinding({ type: "hyperdrive", name: item.binding, id: item.id })
    }
  }
  if (Array.isArray(cfg.durable_objects?.bindings)) {
    for (const item of cfg.durable_objects.bindings) {
      if (!item?.name || !item?.class_name) continue
      pushBinding({
        type: "durable_object_namespace",
        name: item.name,
        class_name: item.class_name,
        ...(item.script_name ? { script_name: item.script_name } : {}),
      })
    }
  }
  if (cfg.mtls_certificates?.length) {
    warnings.push("mtls_certificates no se adjuntan automáticamente en el despliegue directo.")
  }
  if (cfg.assets) {
    warnings.push(
      "La configuración 'assets' de Workers no se sube en el despliegue directo; usa Cloudflare Pages o sube los assets con la API.",
    )
  }
  if (cfg.routes?.length) {
    warnings.push(
      "Las rutas personalizadas ('routes') no se modifican automáticamente; gestiónalas con cloudflare_api_request o desde el dashboard.",
    )
  }
  if (cfg.triggers?.crons?.length || cfg.crons?.length) {
    warnings.push("Los cron triggers no se actualizan en el despliegue directo; configúralos con cloudflare_api_request.")
  }
  if (cfg.queues?.consumers?.length) {
    warnings.push("Los consumers de colas no se actualizan en el despliegue directo.")
  }
  if (cfg.durable_objects?.migrations?.length) {
    warnings.push(
      "Las migraciones de Durable Objects no se envían en el despliegue directo; si necesitas migraciones, aplícalas con la API.",
    )
  }

  for (const [name, value] of Object.entries(envVars || {})) {
    if (value === null || value === undefined) continue
    pushBinding({ type: "plain_text", name, text: String(value) })
  }

  const compatibilityDate =
    typeof cfg.compatibility_date === "string" && cfg.compatibility_date
      ? cfg.compatibility_date
      : todayDate()
  const compatibilityFlags = Array.isArray(cfg.compatibility_flags)
    ? cfg.compatibility_flags.filter((f) => typeof f === "string")
    : []

  return {
    metadata: {
      main_module: "worker.mjs",
      compatibility_date: compatibilityDate,
      ...(compatibilityFlags.length ? { compatibility_flags: compatibilityFlags } : {}),
      bindings,
    },
    warnings,
  }
}

export function listFilesRecursive(rootDir) {
  const results = []
  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        results.push(full)
      }
    }
  }
  walk(rootDir)
  return results
}

export function relativePosix(rootDir, filePath) {
  const root = resolve(rootDir)
  const file = resolve(filePath)
  const rel = file.slice(root.length).replace(/^\/+/, "")
  return rel.split(/[\\/]+/).join("/")
}

const MIME_TYPES = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  cjs: "application/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  bmp: "image/bmp",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  eot: "application/vnd.ms-fontobject",
  wasm: "application/wasm",
  pdf: "application/pdf",
  zip: "application/zip",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  webmanifest: "application/manifest+json",
  manifest: "text/cache-manifest",
}

export function contentTypeFor(filePath) {
  const ext = extname(filePath).slice(1).toLowerCase()
  return MIME_TYPES[ext] || "application/octet-stream"
}
