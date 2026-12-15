// `luna-editor setup`: a question-and-answer walkthrough for getting a website going, whether
// on a domain you just bought, a domain you already use, or just on this computer for now.
import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { buildSite } from './build.mjs'
import { CONFIG_FILENAME, initProject, loadConfig } from './config.mjs'
import { goOnline, parseDomain } from './online.mjs'

async function exists(p) {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Terminal prompts

export function terminalIO({ input = process.stdin, output = process.stdout } = {}) {
  const color = Boolean(output.isTTY) && !process.env.NO_COLOR
  const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s)
  return {
    bold: paint('1'),
    dim: paint('2'),
    say: (line = '') => output.write(line + '\n'),
    // A fresh readline per question, so nothing holds the terminal while wrangler asks its own.
    async line(question) {
      const rl = readline.createInterface({ input, output })
      let done = false
      const quit = () => {
        if (done) return
        output.write('\n')
        process.exit(130)
      }
      rl.on('SIGINT', quit)
      rl.on('close', quit)
      try {
        return await rl.question(question)
      } finally {
        done = true
        rl.close()
      }
    },
  }
}

async function ask(io, question, { def = '', validate } = {}) {
  for (;;) {
    const raw = (await io.line(`${io.bold(question)}${def ? io.dim(` [${def}]`) : ''} `)).trim()
    const value = raw || def
    if (!value) {
      io.say('  Please type an answer.')
      continue
    }
    if (!validate) return value
    try {
      return await validate(value)
    } catch (err) {
      io.say(`  ${err.message}`)
    }
  }
}

async function choose(io, question, options) {
  io.say(io.bold(question))
  options.forEach((o, i) => io.say(`  ${i + 1}) ${o.label}${o.hint ? io.dim(`  (${o.hint})`) : ''}`))
  for (;;) {
    const raw = (await io.line(`Type 1-${options.length}: `)).trim()
    const n = Number(raw)
    if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1].value
    io.say(`  Please type a number from 1 to ${options.length}.`)
  }
}

async function confirm(io, question, def = true) {
  for (;;) {
    const raw = (await io.line(`${io.bold(question)} ${io.dim(def ? '[Y/n]' : '[y/N]')} `)).trim().toLowerCase()
    if (!raw) return def
    if (raw === 'y' || raw === 'yes') return true
    if (raw === 'n' || raw === 'no') return false
    io.say('  Please answer y or n.')
  }
}

// ---------------------------------------------------------------------------
// Sites this computer has worked on, so "keep working on a website" can list them.

export function defaultRegistryPath() {
  const base =
    process.platform === 'win32'
      ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(base, 'luna-editor', 'sites.json')
}

async function readRegistry(file) {
  try {
    const list = JSON.parse(await readFile(file, 'utf8'))
    return Array.isArray(list) ? list.filter((s) => typeof s?.root === 'string') : []
  } catch {
    return []
  }
}

export async function rememberSite(root, file = defaultRegistryPath()) {
  const list = (await readRegistry(file)).filter((s) => s.root !== root)
  list.unshift({ root, lastUsed: new Date().toISOString() })
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(list.slice(0, 50), null, 2) + '\n', 'utf8')
}

export async function knownSites(file = defaultRegistryPath()) {
  const sites = []
  for (const { root } of await readRegistry(file)) {
    if (!(await isSiteFolder(root))) continue
    const config = await loadConfig(root).catch(() => null)
    if (config) sites.push({ root, siteName: config.siteName, domain: config.domain, online: config.canPublish })
  }
  return sites
}

async function isSiteFolder(root) {
  for (const marker of [CONFIG_FILENAME, 'site.json', path.join('src', 'site.json')]) {
    if (await exists(path.join(root, marker))) return true
  }
  return false
}

// ---------------------------------------------------------------------------
// Helpers for the questions

function tildify(p, home) {
  return p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p
}

function expandPath(input, { home, cwd }) {
  const p = input.trim()
  if (p === '~') return home
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(home, p.slice(2))
  return path.resolve(cwd, p)
}

function nameFromDomain(domain) {
  const label = domain.replace(/^www\./, '').split('.')[0]
  return label.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'my-site'
}

// Answers on a domain that's already in use: anything at all means something is there.
export async function probeDomain(domain, fetchImpl = fetch) {
  for (const url of [`https://${domain}/`, `http://${domain}/`]) {
    try {
      await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(8000) })
      return { up: true, url }
    } catch {
      // try the next one
    }
  }
  return { up: false }
}

async function askDomain(io, question) {
  return ask(io, question, { validate: parseDomain })
}

async function askNewFolder(io, ctx, suggested) {
  for (;;) {
    const root = await ask(io, 'Where should its files go on this computer?', {
      def: tildify(path.join(ctx.home, 'websites', suggested), ctx.home),
      validate: (v) => expandPath(v, ctx),
    })
    if (await isSiteFolder(root)) {
      if (await confirm(io, 'That folder already has a Luna Editor website in it. Use that one?')) {
        return { root, isNew: false }
      }
      continue
    }
    const entries = await readdir(root).catch(() => [])
    if (entries.length) {
      if (await confirm(io, 'That folder already has other files in it. Put the website there anyway? (nothing gets deleted)', false)) {
        return { root, isNew: true }
      }
      continue
    }
    return { root, isNew: true }
  }
}

async function askExistingFolder(io, ctx) {
  const root = await ask(io, "Where is the website's folder?", {
    validate: async (v) => {
      const root = expandPath(v, ctx)
      if (await isSiteFolder(root)) return root
      throw new Error(
        "There's no Luna Editor website in that folder (no site.json). If you made it on another computer, copy its whole folder over first."
      )
    },
  })
  return { root, isNew: false }
}

const NEW = 'new'
const OTHER = 'other'

// Which website? Lists the ones this computer knows about, plus a new one or another folder.
async function pickSite(io, ctx, { question, allowNew, suggested, askWhenNoneKnown = true }) {
  let pick
  if (!ctx.sites.length && allowNew && !askWhenNoneKnown) {
    pick = NEW
  } else if (!ctx.sites.length && !allowNew) {
    pick = OTHER
  } else {
    pick = await choose(io, question, [
      ...ctx.sites.map((s) => ({
        value: s.root,
        label: s.siteName,
        hint: `${s.online && s.domain ? s.domain : 'not online yet'} · ${tildify(s.root, ctx.home)}`,
      })),
      ...(allowNew ? [{ value: NEW, label: 'A brand-new website' }] : []),
      { value: OTHER, label: ctx.sites.length ? 'A different folder…' : 'A Luna Editor website folder I already have' },
    ])
  }
  if (pick === OTHER) return askExistingFolder(io, ctx)
  if (pick !== NEW) return { root: pick, isNew: false }
  const folder = await askNewFolder(io, ctx, suggested)
  if (!folder.isNew) return folder
  const siteName = await ask(io, "What's your website called?", { def: nameFromDomain(suggested) })
  return { ...folder, siteName }
}

function showPlan(io, rows) {
  io.say('')
  io.say(io.bold("Here's the plan:"))
  for (const [label, value] of rows) io.say(`  ${(label + ':').padEnd(10)} ${value}`)
  io.say('')
}

async function putOnline(io, ctx, site, domain, note) {
  const name = site.siteName || (await loadConfig(site.root)).siteName
  showPlan(io, [
    ['Website', `${name}  ${io.dim(`${tildify(site.root, ctx.home)}${site.isNew ? ', new' : ''}`)}`],
    ['Address', `https://${domain}${note ? io.dim(`  (${note})`) : ''}`],
    ['Hosting', 'Cloudflare, free plan'],
  ])
  if (!(await confirm(io, 'Go ahead?'))) {
    io.say('Okay, nothing was changed.')
    return null
  }
  const result = await ctx.online(site.root, { domain, siteName: site.siteName }, ctx.onlineDeps)
  io.say('')
  io.say(io.bold(`Your website is uploaded. It shows up at ${result.url} in a minute or two; this window will say when.`))
  io.say('Opening the editor now. Change anything you like, then press Publish ↗ to put it online.')
  return { root: site.root }
}

// Editors open on this computer right now (they listen on 4397 and the ports after it).
export async function findOpenEditors(fetchImpl = fetch, ports = Array.from({ length: 20 }, (_, i) => 4397 + i)) {
  const found = await Promise.all(
    ports.map(async (port) => {
      try {
        const res = await fetchImpl(`http://127.0.0.1:${port}/editor/config`, { signal: AbortSignal.timeout(1000) })
        const cfg = res.ok ? await res.json() : null
        return cfg?.siteName ? { port, siteName: cfg.siteName, switchesItself: Boolean(cfg.bootId) } : null
      } catch {
        return null
      }
    })
  )
  return found.filter(Boolean)
}

// ---------------------------------------------------------------------------
// The walkthrough. Returns { root } of the site to open in the editor, or null to stop.

export async function runWizard(deps = {}) {
  const ctx = {
    io: deps.io || terminalIO(),
    home: deps.home || os.homedir(),
    cwd: deps.cwd || process.cwd(),
    registry: deps.registry || defaultRegistryPath(),
    online: deps.online || goOnline,
    onlineDeps: deps.onlineDeps || {},
    probe: deps.probe || probeDomain,
    findEditors: deps.findEditors || findOpenEditors,
  }
  const { io } = ctx
  ctx.sites = await knownSites(ctx.registry)

  io.say('')
  if (deps.updated) {
    // The installer just swapped in a new version; say what that means for editors already open.
    for (const editor of await ctx.findEditors()) {
      io.say(
        editor.switchesItself
          ? `The editor for "${editor.siteName}" is open and switches to the new version by itself.`
          : `The editor for "${editor.siteName}" (localhost:${editor.port}) was started before this update. ` +
              'Close it (Ctrl+C in its window) and open it again to get the new version.'
      )
    }
  } else {
    io.say(io.bold('Luna Editor setup'))
    io.say(io.dim('Answer a few questions and your website will be ready to edit. Press Ctrl+C to stop anytime.'))
  }
  io.say('')

  const task = await choose(io, deps.updated ? 'Anything else?' : 'What would you like to do?', [
    { value: 'new-domain', label: 'Make a website on a domain I just bought' },
    { value: 'used-domain', label: 'Put a website on a domain I already use', hint: 'replace an old site, or add a subdomain' },
    { value: 'open', label: 'Keep working on a website I made with Luna Editor' },
    { value: 'local', label: 'Just try it out on this computer', hint: 'no domain needed yet' },
    ...(deps.updated ? [{ value: 'done', label: 'Nothing else for now' }] : []),
  ])
  if (task === 'done') return null
  io.say('')

  let result = null
  if (task === 'new-domain') {
    const domain = await askDomain(io, "What's your domain? (like mycorner.net)")
    const site = await pickSite(io, ctx, {
      question: `Which website should go on ${domain}?`,
      allowNew: true,
      suggested: domain,
      askWhenNoneKnown: false,
    })
    result = await putOnline(io, ctx, site, domain)
  }

  if (task === 'used-domain') {
    let domain = await askDomain(io, 'Which domain? (like mycorner.net)')
    let note = ''
    io.say(io.dim(`  Checking what's at ${domain} right now…`))
    const current = await ctx.probe(domain)
    if (current.up) {
      const apex = domain.replace(/^www\./, '')
      io.say(`${domain} is showing something right now (a website, or a "parked" page from where you bought it).`)
      const where = await choose(io, 'Where should your Luna Editor website go?', [
        { value: 'replace', label: `On ${domain} itself`, hint: "replaces what's there now" },
        { value: 'sub', label: `On a subdomain, like shrine.${apex}`, hint: 'what is there now stays' },
      ])
      if (where === 'sub') {
        domain = await ask(io, 'Which subdomain?', {
          def: `shrine.${apex}`,
          validate: (v) => parseDomain(v.includes('.') ? v : `${v}.${apex}`),
        })
      } else {
        note = "replaces what's there now"
        io.say(io.dim('  When it deploys, Cloudflare will ask whether to replace the old DNS records. Answer yes.'))
      }
    } else {
      io.say(`Nothing is showing at ${domain} yet, so there's nothing to replace.`)
    }
    io.say('')
    const site = await pickSite(io, ctx, { question: `Which website should go on ${domain}?`, allowNew: true, suggested: domain })
    result = await putOnline(io, ctx, site, domain, note)
  }

  if (task === 'open') {
    const site = await pickSite(io, ctx, { question: 'Which website?', allowNew: false })
    const config = await loadConfig(site.root)
    if (config.canPublish) {
      io.say(`"${config.siteName}" publishes ${config.domain ? `to https://${config.domain}` : `with: ${config.publishCommand}`}. Press Publish ↗ in the editor to update it.`)
      result = { root: site.root }
    } else {
      io.say(`"${config.siteName}" isn't online yet.`)
      if (await confirm(io, 'Put it online now? You need a domain for this.', false)) {
        const domain = await askDomain(io, "What's the domain? (like mycorner.net)")
        result = await putOnline(io, ctx, site, domain)
      } else {
        result = { root: site.root }
      }
    }
  }

  if (task === 'local') {
    const siteName = await ask(io, "What's your website called?", { def: 'My Weird Site' })
    const folder = await askNewFolder(io, ctx, slugify(siteName))
    const { config } = await initProject(folder.root, { siteName })
    if (config.autoBuild) await buildSite(config)
    io.say('')
    io.say(io.bold(`"${config.siteName}" is ready in ${tildify(folder.root, ctx.home)}`))
    io.say('Once you have a domain, run "luna-editor setup" again and choose "Keep working on a website".')
    result = { root: folder.root }
  }

  if (result) await rememberSite(result.root, ctx.registry).catch(() => {})
  return result
}
