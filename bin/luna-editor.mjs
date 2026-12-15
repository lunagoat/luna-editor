#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { buildSite } from '../lib/build.mjs'
import { initProject, loadConfig } from '../lib/config.mjs'
import { goOnline } from '../lib/online.mjs'
import { startServer } from '../lib/server.mjs'
import { rememberSite, runWizard } from '../lib/wizard.mjs'

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))

async function getVersion() {
  const pkg = JSON.parse(await readFile(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  return pkg.version
}

function printHelp() {
  console.log(`
Luna Editor — visual editor for building weird, personal static websites.

Usage:
  luna-editor setup                    Answer a few questions to start a website, put one online at
                                       your domain, or reopen one (also what plain "luna-editor" does
                                       outside a website folder)
  luna-editor [dir] [options]          Start the editor & live preview for a website directory
  luna-editor init [dir] [options]     Initialize a website directory without starting the server
  luna-editor build [dir] [options]    Build static HTML/CSS/JS/media into the output folder
  luna-editor online [dir] [options]   Same as setup's "put it online", without questions: needs
                                       --domain. Free Cloudflare hosting; safe to re-run.

Options:
  -p, --port <number>       Local port to run on (default: 4397)
  -n, --name <title>        Website name (used when initializing or overriding config)
  -d, --domain <host>       Custom domain (e.g. mysite.com)
  -o, --out <dir>           Static output directory relative to site root (default: dist)
  --publish-cmd <command>   Shell command run by the Publish button (saved on init)
  --cloudflare              Also scaffold media-worker.mjs and wrangler.jsonc (with init)
  --no-auto-build           Skip rebuilding static files automatically on Save draft
  --open                    Open the editor in your browser automatically
  --no-start                With online: stop after deploying instead of opening the editor
  -h, --help                Show this help message
  -v, --version             Show version

Examples:
  luna-editor setup
  luna-editor ~/my-weird-site
  luna-editor init ~/my-weird-site --name "My Corner" --domain mycorner.net
  luna-editor build ~/my-weird-site
  luna-editor online ~/my-weird-site --domain mycorner.net
`)
}

function parseArgs(argv) {
  const opts = {
    command: 'serve',
    dir: null,
    dirGiven: false,
    port: undefined,
    strictPort: false,
    siteName: undefined,
    domain: undefined,
    outDir: undefined,
    publishCommand: undefined,
    cloudflare: false,
    autoBuild: undefined,
    open: false,
    start: true,
    help: false,
    version: false,
  }

  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') opts.help = true
    else if (arg === '-v' || arg === '--version') opts.version = true
    else if (arg === '--open') opts.open = true
    else if (arg === '--no-start') opts.start = false
    else if (arg === '--cloudflare') opts.cloudflare = true
    else if (arg === '--no-auto-build') opts.autoBuild = false
    else if (arg === '-p' || arg === '--port') {
      opts.port = Number(argv[++i])
      opts.strictPort = true
    } else if (arg.startsWith('--port=')) {
      opts.port = Number(arg.slice('--port='.length))
      opts.strictPort = true
    } else if (arg === '-n' || arg === '--name') opts.siteName = argv[++i]
    else if (arg.startsWith('--name=')) opts.siteName = arg.slice('--name='.length)
    else if (arg === '-d' || arg === '--domain') opts.domain = argv[++i]
    else if (arg.startsWith('--domain=')) opts.domain = arg.slice('--domain='.length)
    else if (arg === '-o' || arg === '--out') opts.outDir = argv[++i]
    else if (arg.startsWith('--out=')) opts.outDir = arg.slice('--out='.length)
    else if (arg === '--publish-cmd') opts.publishCommand = argv[++i]
    else if (arg.startsWith('--publish-cmd=')) opts.publishCommand = arg.slice('--publish-cmd='.length)
    else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      positional.push(arg)
    }
  }

  if (positional.length && ['setup', 'init', 'build', 'online', 'dev', 'serve'].includes(positional[0])) {
    const sub = positional.shift()
    opts.command = sub === 'dev' ? 'serve' : sub
  }
  opts.dirGiven = positional.length > 0
  opts.dir = positional[0] || '.'
  return opts
}

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open'
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true })
  child.on('error', () => {})
  child.unref()
}

async function exists(p) {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

async function ask(question) {
  if (!process.stdin.isTTY) {
    throw new Error('Which domain should the site use? Pass it with --domain (e.g. --domain mycorner.net).')
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    return (await rl.question(question)).trim()
  } finally {
    rl.close()
  }
}

async function serve(targetDir, opts) {
  let config = await loadConfig(targetDir, {
    siteName: opts.siteName,
    domain: opts.domain,
    outDir: opts.outDir,
    port: opts.port,
    autoBuild: opts.autoBuild,
  })

  // Auto-initialize if the target directory doesn't have a data file yet.
  if (!(await exists(config.dataPath))) {
    const init = await initProject(targetDir, {
      siteName: opts.siteName,
      domain: opts.domain,
      outDir: opts.outDir,
      publishCommand: opts.publishCommand,
      port: opts.port,
      cloudflare: opts.cloudflare,
    })
    config = await loadConfig(targetDir, {
      siteName: opts.siteName,
      domain: opts.domain,
      outDir: opts.outDir,
      port: opts.port,
      autoBuild: opts.autoBuild,
    })
    if (config.autoBuild) {
      await buildSite(config)
    }
    if (init.created.length) {
      console.log(`Set up new website in ${config.root} (${init.created.join(', ')})`)
    }
  }

  await rememberSite(config.root).catch(() => {})

  const running = await startServer(config, {
    port: opts.port ?? config.port,
    strictPort: opts.strictPort,
  })

  console.log('')
  console.log(`  Luna Editor · ${config.siteName}`)
  console.log('  ──────────────────────────────────────────')
  console.log(`  Editor:    ${running.editorUrl}`)
  console.log(`  Live site: ${running.url}`)
  console.log(`  Directory: ${config.root}`)
  console.log(`  Data file: ${config.dataFile}`)
  if (config.autoBuild) {
    console.log(`  Output:    ${config.outPath}`)
  }
  if (config.canPublish) {
    console.log(`  Publish:   ${config.publishCommand}`)
  }
  console.log('')
  console.log('  Press Ctrl+C to stop.')
  console.log('')

  if (opts.open) openBrowser(running.editorUrl)

  const shutdown = () => {
    running.close().finally(() => process.exit(0))
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))

  if (opts.help) {
    printHelp()
    return
  }
  if (opts.version) {
    console.log(await getVersion())
    return
  }

  const targetDir = path.resolve(opts.dir)

  // Plain "luna-editor" outside a website folder asks what to do rather than turning
  // whatever folder you're in into a website.
  const isSite = async (dir) =>
    (await exists(path.join(dir, 'luna-editor.json'))) ||
    (await exists(path.join(dir, 'site.json'))) ||
    (await exists(path.join(dir, 'src', 'site.json')))
  const interactive = process.stdin.isTTY && process.stdout.isTTY
  if (
    opts.command === 'setup' ||
    (opts.command === 'serve' && !opts.dirGiven && interactive && !(await isSite(targetDir)))
  ) {
    if (!interactive) throw new Error('"luna-editor setup" asks questions, so run it in a terminal.')
    const picked = await runWizard()
    if (picked) await serve(picked.root, { port: opts.port, strictPort: opts.strictPort, open: true })
    return
  }

  if (opts.command === 'init') {
    const { config, created } = await initProject(targetDir, {
      siteName: opts.siteName,
      domain: opts.domain,
      outDir: opts.outDir,
      publishCommand: opts.publishCommand,
      port: opts.port,
      cloudflare: opts.cloudflare,
    })
    const built = config.detected === 'astro' ? null : await buildSite(config)
    console.log(`\nInitialized Luna Editor in ${config.root}`)
    if (created.length) console.log(`  Created: ${created.join(', ')}`)
    if (built) console.log(`  Built:   ${built.pageCount} page(s) → ${config.outDir}`)
    console.log(`\nStart editing:\n  luna-editor ${JSON.stringify(opts.dir)}\n`)
    return
  }

  if (opts.command === 'build') {
    const config = await loadConfig(targetDir, {
      siteName: opts.siteName,
      domain: opts.domain,
      outDir: opts.outDir,
    })
    if (!(await exists(config.dataPath))) {
      throw new Error(`No ${config.dataFile} found in ${config.root}. Run "luna-editor init" first.`)
    }
    const result = await buildSite(config)
    console.log(
      `Built ${result.pageCount} page${result.pageCount === 1 ? '' : 's'} and ${result.uploadCount} media file${
        result.uploadCount === 1 ? '' : 's'
      } → ${result.outDir}`
    )
    return
  }

  if (opts.command === 'online') {
    const result = await goOnline(
      targetDir,
      { domain: opts.domain, siteName: opts.siteName },
      { ask, open: openBrowser }
    )
    console.log('')
    console.log(`  Your site is ${result.live ? 'online' : 'deployed'} at ${result.url}`)
    console.log('  From now on, edit locally and press Publish ↗ in the editor to update it.')
    if (!opts.start) {
      console.log(`\n  Start editing:\n    luna-editor ${JSON.stringify(opts.dir)}\n`)
      return
    }
    await serve(targetDir, { port: opts.port, strictPort: opts.strictPort, open: true })
    return
  }

  await serve(targetDir, opts)
}

main().catch((err) => {
  console.error('Error:', err.message)
  process.exit(1)
})
