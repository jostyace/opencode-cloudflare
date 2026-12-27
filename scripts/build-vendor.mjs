#!/usr/bin/env node
// Rebuilds the vendored ESM bundles in vendor/ from the dependencies in tools/.
import { mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const scriptsDir = dirname(fileURLToPath(import.meta.url))
const rootDir = join(scriptsDir, "..")
const toolsDir = join(rootDir, "tools")
const vendorDir = join(rootDir, "vendor")

mkdirSync(vendorDir, { recursive: true })

const esbuild = (await import(pathToFileURL(join(toolsDir, "node_modules/esbuild/lib/main.js")).href)).default

const targets = [
  { entry: "node_modules/@noble/hashes/blake3.js", outfile: "blake3.mjs" },
  { entry: "node_modules/smol-toml/dist/index.js", outfile: "toml.mjs" },
]

for (const target of targets) {
  await esbuild.build({
    entryPoints: [join(toolsDir, target.entry)],
    absWorkingDir: toolsDir,
    bundle: true,
    format: "esm",
    platform: "node",
    minify: true,
    outfile: join(vendorDir, target.outfile),
    logLevel: "info",
  })
}
