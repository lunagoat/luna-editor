import { createHash } from 'node:crypto'
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStarterSite } from './starter.mjs'

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))
export const CONFIG_FILENAME = 'luna-editor.json'

async function exists(filePath) {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

function prettifyName(dirPath) {
  const base = path.basename(path.resolve(dirPath))
  if (!base || base === '/' || base === '.') return 'My Site'
  return base
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

function normalizeDomain(domain) {
  return String(domain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase()
}

export function hostsForDomain(domain) {
  const clean = normalizeDomain(domain)
  if (!clean) return []
  const bare = clean.replace(/^www\./, '')
  return [...new Set([clean, bare, 'www.' + bare])]
}

function resolveInside(root, relPath, fallback) {
  const target = path.resolve(root, relPath || fallback)
  const rel = path.relative(root, target)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path "${relPath}" must stay inside the website directory (${root}).`)
  }
  return target
}

// Try to pick up siteName / domain / publishCommand from an existing Astro/Wrangler project.
async function detectExistingProject(root) {
  const hasSrcSite = await exists(path.join(root, 'src', 'site.json'))
  const hasWrangler =
    (await exists(path.join(root, 'wrangler.jsonc'))) ||
    (await exists(path.join(root, 'wrangler.toml')))
  const hasPkg = await exists(path.join(root, 'package.json'))

  let siteName = prettifyName(root)
  let domain = ''
  let publishCommand = ''

  if (hasPkg) {
    try {
      const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
      if (pkg.name && typeof pkg.name === 'string') {
        siteName = prettifyName(pkg.name)
      }
      if (pkg.scripts?.deploy && hasWrangler) {
        publishCommand = 'npm run deploy'
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  if (await exists(path.join(root, 'wrangler.jsonc'))) {
    try {
      const raw = await readFile(path.join(root, 'wrangler.jsonc'), 'utf8')
      const match = raw.match(/"pattern"\s*:\s*"([^"]+)"/)
      if (match) domain = normalizeDomain(match[1])
    } catch {
      // Ignore parse errors
    }
  }

  if (hasSrcSite) {
    return {
      detected: 'astro',
      siteName,
      domain,
      dataFile: 'src/site.json',
      uploadsDir: 'public/uploads',
      publicDir: 'public',
      outDir: 'dist',
      publishCommand,
      autoBuild: false,
      port: 4397,
    }
  }

  return {
    detected: 'standalone',
    siteName,
    domain,
    dataFile: 'site.json',
    uploadsDir: 'uploads',
    publicDir: 'public',
    outDir: 'dist',
    publishCommand,
    autoBuild: true,
    port: 4397,
  }
}

export async function loadConfig(targetDir = '.', overrides = {}) {
  const root = path.resolve(targetDir)
  const configPath = path.join(root, CONFIG_FILENAME)
  const defaults = await detectExistingProject(root)

  let saved = {}
  let hasConfigFile = false
  if (await exists(configPath)) {
    hasConfigFile = true
    try {
      saved = JSON.parse(await readFile(configPath, 'utf8'))
    } catch (err) {
      throw new Error(`Could not parse ${configPath}: ${err.message}`)
    }
  }

  const merged = {
    ...defaults,
    ...saved,
    ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)),
  }

  const domain = normalizeDomain(merged.domain)
  const siteName = String(merged.siteName || prettifyName(root)).trim() || 'My Site'
  const dataFile = String(merged.dataFile || 'site.json')
  const uploadsDir = String(merged.uploadsDir || 'uploads')
  const publicDir = String(merged.publicDir || 'public')
  const outDir = String(merged.outDir || 'dist')
  const publishCommand = typeof merged.publishCommand === 'string' ? merged.publishCommand.trim() : ''
  const autoBuild = merged.autoBuild !== false
  const port = Number.isInteger(Number(merged.port)) && Number(merged.port) > 0 ? Number(merged.port) : 4397

  const dataPath = resolveInside(root, dataFile, 'site.json')
  const uploadsPath = resolveInside(root, uploadsDir, 'uploads')
  const publicPath = resolveInside(root, publicDir, 'public')
  const outPath = resolveInside(root, outDir, 'dist')

  const siteId = createHash('sha256').update(root).digest('hex').slice(0, 12)
  const siteHosts = hostsForDomain(domain)
  const confirmToken = domain || siteName

  return {
    root,
    configPath,
    hasConfigFile,
    detected: defaults.detected,
    siteId,
    siteName,
    domain,
    siteHosts,
    confirmToken,
    dataFile,
    uploadsDir,
    publicDir,
    outDir,
    dataPath,
    uploadsPath,
    publicPath,
    outPath,
    publishCommand,
    canPublish: Boolean(publishCommand),
    autoBuild,
    port,
  }
}

export async function initProject(targetDir = '.', options = {}) {
  const root = path.resolve(targetDir)
  await mkdir(root, { recursive: true })

  const overrides = {}
  if (options.siteName) overrides.siteName = options.siteName
  if (options.domain !== undefined) overrides.domain = options.domain
  if (options.outDir) overrides.outDir = options.outDir
  if (options.publishCommand !== undefined) overrides.publishCommand = options.publishCommand
  if (options.port) overrides.port = options.port

  const config = await loadConfig(root, overrides)
  const created = []

  // Only write luna-editor.json if it doesn't exist yet (or force is set).
  if (!config.hasConfigFile || options.forceConfig) {
    const fileConfig = {
      siteName: config.siteName,
      domain: config.domain,
      dataFile: config.dataFile,
      uploadsDir: config.uploadsDir,
      outDir: config.outDir,
      publishCommand: config.publishCommand,
      autoBuild: config.autoBuild,
      port: config.port,
    }
    await writeFile(config.configPath, JSON.stringify(fileConfig, null, 2) + '\n', 'utf8')
    created.push(CONFIG_FILENAME)
  }

  // Create starter site.json if no data file exists yet.
  if (!(await exists(config.dataPath))) {
    await mkdir(path.dirname(config.dataPath), { recursive: true })
    const starter = createStarterSite(config.siteName)
    await writeFile(config.dataPath, JSON.stringify(starter, null, 2) + '\n', 'utf8')
    created.push(config.dataFile)
  }

  // Ensure uploads directory exists.
  await mkdir(config.uploadsPath, { recursive: true })

  // Optional Cloudflare Worker scaffolding for byte-range video seeking.
  if (options.cloudflare) {
    const workerDest = path.join(root, 'media-worker.mjs')
    if (!(await exists(workerDest))) {
      await copyFile(path.join(PACKAGE_ROOT, 'templates', 'media-worker.mjs'), workerDest)
      created.push('media-worker.mjs')
    }
    const wranglerDest = path.join(root, 'wrangler.jsonc')
    if (!(await exists(wranglerDest))) {
      const slug = config.siteName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'my-site'
      const wrangler = {
        name: slug,
        compatibility_date: new Date().toISOString().slice(0, 10),
        main: 'media-worker.mjs',
        assets: {
          directory: './' + config.outDir.replace(/^\.\/?/, ''),
          binding: 'ASSETS',
          run_worker_first: ['/uploads/*.mp4', '/uploads/*.webm'],
        },
        ...(config.domain
          ? {
              routes: [
                { pattern: config.domain, custom_domain: true },
                { pattern: 'www.' + config.domain.replace(/^www\./, ''), custom_domain: true },
              ],
            }
          : {}),
      }
      await writeFile(wranglerDest, JSON.stringify(wrangler, null, 2) + '\n', 'utf8')
      created.push('wrangler.jsonc')
    }
  }

  return { config: await loadConfig(root, overrides), created }
}
