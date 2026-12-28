import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, statSync } from "node:fs"
import { basename, delimiter, extname, join, relative, resolve } from "node:path"
import { blake3 } from "../vendor/blake3.mjs"
import {
  buildWorkerMetadata,
  contentTypeFor,
  detectProject,
  listFilesRecursive,
  relativePosix,
  sanitizePagesName,
  sanitizeWorkerName,
} from "./config.mjs"
import {
  CloudflareError,
  cfRequest,
  ensurePagesProject,
  resolveAccountId,
  uploadWorker,
} from "./api.mjs"

const MAX_PAGES_FILE_BYTES = 25 * 1024 * 1024
const MAX_UPLOAD_BATCH_BYTES = 45 * 1024 * 1024
const MAX_UPLOAD_BATCH_FILES = 1000
const PAGES_SPECIAL_FILES = new Set(["_headers", "_redirects", "_routes.json"])

function resolveProjectDir(projectDir) {
  const dir = resolve(projectDir || process.cwd())
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new CloudflareError(`El directorio del proyecto no existe o no es una carpeta: ${dir}`)
  }
  return dir
}

async function bundleWorkerEntry(entryPath) {
  let esbuild
  try {
    esbuild = (await import("../tools/node_modules/esbuild/lib/main.js")).default
  } catch (error) {
    throw new CloudflareError(
      `No se pudo cargar esbuild para empaquetar el Worker: ${error?.message || error}`,
    )
  }
  let result
  try {
    result = await esbuild.build({
      entryPoints: [entryPath],
      bundle: true,
      format: "esm",
      platform: "neutral",
      mainFields: ["browser", "module", "main"],
      conditions: ["workerd", "worker", "browser"],
      target: "es2022",
      write: false,
      sourcemap: false,
      logLevel: "silent",
      external: ["node:*", "cloudflare:*"],
      absWorkingDir: resolve(entryPath, ".."),
    })
  } catch (error) {
    const details = Array.isArray(error?.errors)
      ? error.errors
          .map((e) => {
            const loc = e.location ? `${e.location.file}:${e.location.line}:${e.location.column}` : ""
            return `${loc ? `${loc} ` : ""}${e.text}`
          })
          .join("\n")
      : error?.message || String(error)
    throw new CloudflareError(
      `No se pudo empaquetar el Worker con esbuild:\n${details}\n\n` +
        "Sugerencias: verifica que las dependencias del proyecto estén instaladas (npm install) y que el código no dependa de APIs exclusivas de Node no soportadas por Workers. " +
        "Los imports de paquetes npm deben resolverse desde el node_modules del proyecto o del plugin.",
    )
  }
  const files = result?.outputFiles || []
  const mainFile = files.find((f) => /\.(m?js)$/.test(f.path)) || files[0]
  if (!mainFile) throw new CloudflareError("esbuild no generó ningún archivo para el Worker.")
  if (files.length > 1) {
    const extra = files.filter((f) => f !== mainFile).map((f) => basename(f.path))
    throw new CloudflareError(
      `esbuild generó varios archivos (${["worker", ...extra].join(", ")}). ` +
        "El despliegue directo solo admite un módulo principal; usa un único entrypoint o cambia la configuración.",
    )
  }
  return Buffer.from(mainFile.contents).toString("utf8")
}

export async function deployWorker(options = {}, auth) {
  const projectDir = resolveProjectDir(options.projectDir)
  const project = detectProject(projectDir)
  const entryPath = options.entry ? resolve(projectDir, options.entry) : project.workerEntry
  if (!entryPath || !existsSync(entryPath)) {
    throw new CloudflareError(
      `No se encontró el entrypoint del Worker en ${projectDir}. ` +
        "Indica 'entry' o añade 'main' en wrangler.toml/jsonc.",
    )
  }
  if (!statSync(entryPath).isFile()) {
    throw new CloudflareError(`El entrypoint del Worker no es un archivo: ${entryPath}`)
  }
  const scriptName = sanitizeWorkerName(options.name || project.rawName)
  if (options.dryRun) {
    return {
      type: "worker",
      dryRun: true,
      projectDir,
      scriptName,
      entry: relative(projectDir, entryPath),
      wranglerConfig: project.wrangler?.path || null,
    }
  }
  const accId = await resolveAccountId(options.accountId, auth)
  let code
  let bundled = false
  const ext = extname(entryPath).toLowerCase()
  const shouldBundle = options.bundle !== false
  if (shouldBundle) {
    code = await bundleWorkerEntry(entryPath)
    bundled = true
  } else if ([".js", ".mjs", ".cjs"].includes(ext)) {
    code = readFileSync(entryPath, "utf8")
  } else {
    throw new CloudflareError(
      `El entrypoint ${basename(entryPath)} necesita empaquetarse para desplegarse. No desactives 'bundle' para archivos ${ext || "sin extensión"}.`,
    )
  }
  const envVars = {}
  for (const [k, v] of Object.entries(options.envVars || {})) {
    envVars[k] = v === null || v === undefined ? v : String(v)
  }
  const { metadata, warnings } = buildWorkerMetadata(project.config, envVars)
  if (options.compatibilityDate) metadata.compatibility_date = options.compatibilityDate
  if (Array.isArray(options.compatibilityFlags) && options.compatibilityFlags.length) {
    metadata.compatibility_flags = options.compatibilityFlags
  }
  const result = await uploadWorker({
    accountId: accId,
    scriptName,
    code,
    metadata,
    auth,
  })
  return {
    type: "worker",
    projectDir,
    scriptName,
    entry: relative(projectDir, entryPath),
    bundled,
    moduleBytes: Buffer.byteLength(code, "utf8"),
    wranglerConfig: project.wrangler?.path || null,
    warnings,
    ...result,
  }
}

function buildShellInvocation(cmd) {
  if (process.platform === "win32") {
    const comspec = process.env.ComSpec || process.env.COMSPEC || "cmd.exe"
    return { file: comspec, args: ["/d", "/s", "/c", cmd] }
  }
  const shell = existsSync("/bin/sh") ? "/bin/sh" : "sh"
  return { file: shell, args: ["-c", cmd] }
}

function runBuildCommand(projectDir, buildCommand) {
  const pathEntries = []
  if (process.env.PREFIX) pathEntries.push(join(process.env.PREFIX, "bin"))
  if (process.env.HOME) {
    pathEntries.push(join(process.env.HOME, ".local", "bin"))
    const runtimeBin = join(process.env.HOME, "runtime", "bin")
    if (existsSync(runtimeBin)) pathEntries.push(runtimeBin)
  }
  if (process.env.PATH) pathEntries.push(process.env.PATH)
  const env = { ...process.env, PATH: pathEntries.join(delimiter) }
  const cmd = buildCommand || "npm run build"
  const shell = buildShellInvocation(cmd)
  const res = spawnSync(shell.file, shell.args, {
    cwd: projectDir,
    env,
    encoding: "utf8",
    timeout: 10 * 60 * 1000,
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
  })
  if (res.error) throw new CloudflareError(`No se pudo ejecutar el build "${cmd}": ${res.error.message}`)
  if (res.status !== 0) {
    const tail = `${res.stdout || ""}\n${res.stderr || ""}`.trim().split("\n").slice(-20).join("\n")
    throw new CloudflareError(`El build falló (${cmd}, exit ${res.status}):\n${tail}`)
  }
  return { command: cmd, exitCode: res.status }
}

function extForHash(filePath) {
  return extname(filePath).slice(1).toLowerCase()
}

function hashAsset(filePath) {
  const bytes = readFileSync(filePath)
  const base64 = bytes.toString("base64")
  const extension = extForHash(filePath)
  const digest = Buffer.from(blake3(Buffer.from(`${base64}${extension}`, "utf8"))).toString("hex")
  return { bytes, base64, hash: digest.slice(0, 32), contentType: contentTypeFor(filePath) }
}

async function pagesUploadFiles({ files, rootDir, accountId, projectName, auth }) {
  const tokenJson = await cfRequest(
    `/accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/upload-token`,
    { auth },
  )
  const jwt = tokenJson.result?.jwt
  if (!jwt) throw new CloudflareError("Cloudflare no devolvió un upload-token JWT para Pages.")
  const uploadAuth = null
  const jwtHeaders = { Authorization: `Bearer ${jwt}` }
  const assets = []
  let totalBytes = 0
  for (const filePath of files) {
    const stat = statSync(filePath)
    if (stat.size > MAX_PAGES_FILE_BYTES) {
      const rel = relative(process.cwd(), filePath)
      throw new CloudflareError(
        `El archivo ${rel} pesa ${(stat.size / (1024 * 1024)).toFixed(1)} MiB y supera el límite de 25 MiB de Cloudflare Pages.`,
      )
    }
    totalBytes += stat.size
    assets.push({ filePath, rel: relativePosix(rootDir, filePath), ...hashAsset(filePath) })
  }
  const byHash = new Map()
  for (const asset of assets) byHash.set(asset.hash, asset)
  const hashes = [...byHash.keys()]
  const check = await cfRequest("/pages/assets/check-missing", {
    method: "POST",
    body: { hashes },
    auth: uploadAuth,
    authHeaders: jwtHeaders,
  })
  const missing = new Set(Array.isArray(check.result) ? check.result : hashes)
  const toUpload = assets.filter((a) => missing.has(a.hash))
  for (const asset of toUpload) {
    if (asset.bytes.length > MAX_UPLOAD_BATCH_BYTES) {
      throw new CloudflareError(`El archivo ${asset.rel} supera el tamaño máximo de subida por lote.`)
    }
  }
  let uploadedKeys = 0
  let batch = []
  let batchBytes = 0
  let batchHashes = new Set()
  const flush = async () => {
    if (!batch.length) return
    const payload = batch.map((a) => ({
      key: a.hash,
      value: a.base64,
      metadata: { contentType: a.contentType },
      base64: true,
    }))
    const json = await cfRequest("/pages/assets/upload", {
      method: "POST",
      body: payload,
      auth: uploadAuth,
      authHeaders: jwtHeaders,
    })
    const unsuccessful = json.result?.unsuccessful_keys
    if (Array.isArray(unsuccessful) && unsuccessful.length) {
      throw new CloudflareError(
        `Cloudflare rechazó ${unsuccessful.length} archivos al subirlos: ${unsuccessful.slice(0, 5).join(", ")}`,
      )
    }
    uploadedKeys += typeof json.result?.successful_key_count === "number" ? json.result.successful_key_count : batch.length
    for (const a of batch) batchHashes.add(a.hash)
    batch = []
    batchBytes = 0
  }
  for (const asset of toUpload) {
    if (
      batch.length &&
      (batchBytes + asset.bytes.length > MAX_UPLOAD_BATCH_BYTES ||
        batch.length >= MAX_UPLOAD_BATCH_FILES)
    ) {
      await flush()
    }
    if (!batch.some((b) => b.hash === asset.hash)) {
      batch.push(asset)
      batchBytes += asset.bytes.length
    }
  }
  await flush()
  let upsertError = null
  try {
    await cfRequest("/pages/assets/upsert-hashes", {
      method: "POST",
      body: { hashes },
      auth: uploadAuth,
      authHeaders: jwtHeaders,
    })
  } catch (error) {
    upsertError = error?.message || String(error)
  }
  const manifest = {}
  for (const asset of assets) manifest[`/${asset.rel}`] = asset.hash
  return {
    manifest,
    jwtHeaders,
    assetCount: assets.length,
    uniqueAssets: hashes.length,
    uploadedAssets: batchHashes.size,
    skippedAssets: hashes.length - batchHashes.size,
    uploadedKeys,
    totalBytes,
    upsertError,
  }
}

export async function deployPages(options = {}, auth) {
  const projectDir = resolveProjectDir(options.projectDir)
  const project = detectProject(projectDir)
  const projectName = sanitizePagesName(options.projectName || options.name || project.rawName)
  let buildResult = null
  if (options.build) {
    buildResult = runBuildCommand(projectDir, options.buildCommand)
  }
  const refreshed = options.build ? detectProject(projectDir) : project
  let outputDir = options.outputDir
    ? resolve(projectDir, options.outputDir)
    : refreshed.pagesOutputDir || (existsSync(join(projectDir, "index.html")) ? projectDir : null)
  if (!outputDir || !existsSync(outputDir) || !statSync(outputDir).isDirectory()) {
    const hasBuildScript = Boolean(refreshed.packageJson?.scripts?.build)
    throw new CloudflareError(
      `No se encontró el directorio de salida estático para Pages en ${projectDir} ` +
        `(buscado: dist, build, out, .output/public, public o pages_build_output_dir).` +
        (hasBuildScript && !options.build ? ' El proyecto tiene script "build": vuelve a intentarlo con build=true.' : ""),
    )
  }
  outputDir = resolve(outputDir)
  const files = listFilesRecursive(outputDir).filter((filePath) => {
    const rel = relativePosix(outputDir, filePath)
    if (rel.startsWith("_worker.js")) return false
    return true
  })
  const workerFileSkipped = existsSync(join(outputDir, "_worker.js"))
  if (!files.length) {
    throw new CloudflareError(`El directorio de salida ${outputDir} está vacío.`)
  }
  if (!files.some((f) => relativePosix(outputDir, f) === "index.html") && !files.some((f) => relativePosix(outputDir, f).endsWith("/index.html"))) {
    // pages sites without index.html are allowed (SPA) but warn later
  }
  const warnings = []
  if (workerFileSkipped) {
    warnings.push(
      "Se ignoró _worker.js: el despliegue directo por API solo sube archivos estáticos. Para Pages Functions/Advanced Mode usa Wrangler en un equipo de escritorio.",
    )
  }
  if (project.hasFunctionsDir) {
    warnings.push(
      "La carpeta functions/ no se sube en el despliegue directo por API (requiere Wrangler). Solo se publicarán los archivos estáticos.",
    )
  }
  if (project.wrangler && project.config?.routes?.length) {
    warnings.push("Las rutas personalizadas de wrangler no se modifican automáticamente.")
  }
  if (options.dryRun) {
    return {
      type: "pages",
      dryRun: true,
      projectDir,
      projectName,
      outputDir,
      fileCount: files.length,
      build: buildResult,
      wranglerConfig: project.wrangler?.path || null,
    }
  }
  const accId = await resolveAccountId(options.accountId, auth)
  const branch = options.branch || undefined
  const ensured = await ensurePagesProject({
    accountId: accId,
    projectName,
    productionBranch: options.productionBranch || branch || "main",
    auth,
  })
  const uploadInfo = await pagesUploadFiles({
    files,
    rootDir: outputDir,
    accountId: accId,
    projectName,
    auth,
  })
  const form = new FormData()
  form.append("manifest", JSON.stringify(uploadInfo.manifest))
  if (branch) form.append("branch", branch)
  if (options.commitMessage) form.append("commit_message", String(options.commitMessage).slice(0, 384))
  if (options.commitHash) form.append("commit_hash", String(options.commitHash))
  for (const special of PAGES_SPECIAL_FILES) {
    const full = join(outputDir, special)
    if (existsSync(full) && statSync(full).isFile()) {
      const content = readFileSync(full)
      form.append(special, new Blob([content], { type: "application/octet-stream" }), special)
    }
  }
  const deploymentJson = await cfRequest(
    `/accounts/${accId}/pages/projects/${encodeURIComponent(projectName)}/deployments`,
    { method: "POST", formData: form, auth },
  )
  const deployment = deploymentJson.result || {}
  const deploymentWarnings = []
  if (uploadInfo.upsertError) {
    deploymentWarnings.push(`No se pudieron registrar los hashes para caché: ${uploadInfo.upsertError}`)
  }
  return {
    type: "pages",
    projectDir,
    projectName,
    accountId: accId,
    outputDir,
    branch: branch || null,
    projectCreated: ensured.created === true,
    build: buildResult,
    files: uploadInfo.assetCount,
    uploadedAssets: uploadInfo.uploadedAssets,
    skippedAssets: uploadInfo.skippedAssets,
    uploadedBytes: uploadInfo.totalBytes,
    deployment: {
      id: deployment.id,
      url: deployment.url,
      environment: deployment.environment,
      createdOn: deployment.created_on,
      aliases: deployment.aliases,
      latestStage: deployment.latest_stage?.name,
    },
    warnings: [...warnings, ...deploymentWarnings],
  }
}

export function detectDeployTarget(projectDir) {
  const dir = resolveProjectDir(projectDir)
  const project = detectProject(dir)
  return {
    projectDir: dir,
    type: project.type,
    worker: {
      entry: project.workerEntry ? relative(dir, project.workerEntry) : null,
      name: project.workerName,
    },
    pages: {
      outputDir: project.pagesOutputDir ? relative(dir, project.pagesOutputDir) || "." : null,
      name: project.pagesName,
      hasFunctionsDir: project.hasFunctionsDir,
    },
    wranglerConfig: project.wrangler
      ? { path: relative(dir, project.wrangler.path), format: project.wrangler.format }
      : null,
    packageJson: project.packageJson
      ? { name: project.packageJson.name || null, buildScript: project.packageJson.scripts?.build || null }
      : null,
  }
}

export async function deployAuto(options = {}, auth) {
  const projectDir = resolveProjectDir(options.projectDir)
  const project = detectProject(projectDir)
  const requested = options.type || "auto"
  let target = requested
  if (requested === "auto") {
    if (project.type === "unknown") {
      throw new CloudflareError(
        `No se pudo detectar el tipo de proyecto en ${projectDir}. ` +
          "Indica type='workers' o type='pages', o crea un wrangler.toml/jsonc o un directorio dist/ con index.html.",
      )
    }
    target = project.type
  }
  if (target === "workers") return deployWorker({ ...options, projectDir }, auth)
  if (target === "pages") return deployPages({ ...options, projectDir }, auth)
  throw new CloudflareError("El tipo de despliegue debe ser 'workers', 'pages' o 'auto'.")
}
