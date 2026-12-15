#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { buildSite } from '../lib/build.mjs'
import { initProject, loadConfig } from '../lib/config.mjs'
import { goOnline } from '../lib/online.mjs'
import { startServer } from '../lib/server.mjs'
import { rememberSite, runWizard } from '../lib/wizard.mjs'

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))
const BIN_PATH = fileURLToPath(import.meta.url)
// install.sh rewrites this file as its very last step; a change means a new version is ready.
const INSTALL_STAMP = path.join(PACKAGE_ROOT, '.installed')
// Exit code an editor server uses to ask its supervisor for a restart on the new version.
const RESTART_EXIT = 75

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
  luna-editor update                   Download the newest Luna Editor (same as re-running the
                                       install command). Open editors switch over by themselves.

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
  luna-editor update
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
    updated: false,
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
    else if (arg === '--updated') opts.updated = true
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

  if (positional.length && ['setup', 'init', 'build', 'online', 'update', 'dev', 'serve'].includes(positional[0])) {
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

// The editor server runs in a child process, so that after an update it can be swapped for the
// new version in the same terminal, on the same port, without you restarting anything.
function supervise(targetDir, opts) {
  const base = [BIN_PATH, path.resolve(targetDir)]
  if (opts.siteName) base.push('--name', opts.siteName)
  if (opts.domain) base.push('--domain', opts.domain)
  if (opts.outDir) base.push('--out', opts.outDir)
  if (opts.publishCommand !== undefined) base.push('--publish-cmd', opts.publishCommand)
  if (opts.cloudflare) base.push('--cloudflare')
  if (opts.autoBuild === false) base.push('--no-auto-build')

  let port = opts.port
  let restarts = 0
  let child = null
  const start = () => {
    const args = [...base]
    if (port !== undefined) args.push('--port', String(port))
    if (opts.open && restarts === 0) args.push('--open')
    child = spawn(process.execPath, args, {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env, LUNA_EDITOR_SERVER: '1', LUNA_EDITOR_RESTARTED: restarts ? '1' : '' },
    })
    child.on('message', (msg) => {
      if (Number.isInteger(msg?.port)) port = msg.port
    })
    child.on('exit', (code, signal) => {
      if (code === RESTART_EXIT) {
        restarts++
        start()
        return
      }
      process.exit(code ?? (signal ? 1 : 0))
    })
  }
  // Ctrl+C in a terminal reaches the child too; either way the child shuts down and we follow.
  process.on('SIGINT', () => child?.kill('SIGINT'))
  process.on('SIGTERM', () => child?.kill('SIGTERM'))
  start()
}

async function readStamp() {
  return readFile(INSTALL_STAMP, 'utf8').then((s) => s.trim(), () => null)
}

async function serve(targetDir, opts) {
  if (process.env.LUNA_EDITOR_SERVER !== '1') return supervise(targetDir, opts)
  const installedAtStart = await readStamp()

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

  process.send?.({ port: running.port })
  process.channel?.unref()

  if (process.env.LUNA_EDITOR_RESTARTED) {
    console.log(`  Now running Luna Editor ${await getVersion()} at ${running.editorUrl}`)
    console.log('  The editor tab reloads by itself (once your changes are saved).')
    console.log('')
  } else {
    printBanner(config, running)
  }

  if (opts.open) openBrowser(running.editorUrl)

  let stopping = false
  const stop = (code) => {
    if (stopping) return
    stopping = true
    running.close().finally(() => process.exit(code))
  }
  process.on('SIGINT', () => stop(0))
  process.on('SIGTERM', () => stop(0))

  // Only a supervised server can restart itself; an unsupervised one would just quit.
  if (process.send) {
    const timer = setInterval(async () => {
      const stamp = await readStamp()
      if (!stamp || stamp === installedAtStart || stopping) return
      clearInterval(timer)
      console.log('')
      console.log('  Luna Editor was updated. Switching to the new version…')
      stop(RESTART_EXIT)
    }, 2000)
    timer.unref()
  }
}

function printBanner(config, running) {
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
}

// Re-runs the installer from GitHub into this same install, exactly like the install command.
async function update() {
  if (await exists(path.join(PACKAGE_ROOT, '.git'))) {
    throw new Error(`This copy of Luna Editor (${PACKAGE_ROOT}) is a git checkout. Update it with "git pull" instead.`)
  }
  if (process.platform === 'win32') {
    throw new Error('To update, run the install command from the README again.')
  }
  const owner = process.env.LUNA_EDITOR_REPO_OWNER || 'lunagoat'
  const name = process.env.LUNA_EDITOR_REPO_NAME || 'luna-editor'
  const branch = process.env.LUNA_EDITOR_BRANCH || 'main'
  const url = `https://raw.githubusercontent.com/${owner}/${name}/${branch}/install.sh`
  console.log(`You have Luna Editor ${await getVersion()}. Checking github.com/${owner}/${name} for the newest version…`)
  // Downloaded to its own empty folder first, so a failed download can't run half a script.
  const script = [
    'dir=$(mktemp -d "${TMPDIR:-/tmp}/luna-editor-update.XXXXXX") || exit 1',
    'curl -fsSL "$0" -o "$dir/install.sh" && sh "$dir/install.sh" --install-dir "$1"',
    'status=$?',
    'rm -rf "$dir"',
    'exit $status',
  ].join('\n')
  const code = await new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', script, url, path.resolve(PACKAGE_ROOT)], { stdio: 'inherit', cwd: os.homedir() })
    child.on('error', reject)
    child.on('exit', (c) => resolve(c ?? 1))
  })
  if (code !== 0) throw new Error('The update did not finish (see the messages above). Your current version still works.')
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
  if (opts.command === 'update') {
    await update()
    return
  }

  if (
    opts.command === 'setup' ||
    (opts.command === 'serve' && !opts.dirGiven && interactive && !(await isSite(targetDir)))
  ) {
    if (!interactive) throw new Error('"luna-editor setup" asks questions, so run it in a terminal.')
    const picked = await runWizard({ updated: opts.updated })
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
    if (!opts.start) {
      const live = await result.live
      console.log(`  Your site is ${live ? 'online' : 'deployed'} at ${result.url}`)
      console.log('  From now on, edit locally and press Publish ↗ in the editor to update it.')
      console.log(`\n  Start editing:\n    luna-editor ${JSON.stringify(opts.dir)}\n`)
      return
    }
    // The editor doesn't need the site to be live, so it opens now; this window says when it is.
    console.log('')
    console.log(`  Your site is uploaded. It shows up at ${result.url} in a minute or two; this window will say when.`)
    console.log('  From now on, edit locally and press Publish ↗ in the editor to update it.')
    await serve(targetDir, { port: opts.port, strictPort: opts.strictPort, open: true })
    return
  }

  await serve(targetDir, opts)
}

main().catch((err) => {
  console.error('Error:', err.message)
  process.exit(1)
})
