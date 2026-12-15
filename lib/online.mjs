// `luna-editor online`: takes a site directory and a domain you already own, and gets it
// live on Cloudflare Workers (free plan) with HTTPS, ready to edit and re-publish.
//
// Every step checks before it acts, so the command can be stopped and re-run at any point.
import { spawn } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildSite } from './build.mjs'
import { initProject, loadConfig } from './config.mjs'

export const WRANGLER = 'wrangler@4'
export const PUBLISH_COMMAND = `npx --yes ${WRANGLER} deploy`
const CF_API = 'https://api.cloudflare.com/client/v4'
export const ONBOARD_URL = 'https://dash.cloudflare.com/?to=/:account/domains/overview'

const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/

export function parseDomain(input) {
  const clean = String(input || '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '')
  if (!DOMAIN_RE.test(clean)) {
    throw new Error(`"${input}" doesn't look like a domain name (expected something like mycorner.net).`)
  }
  return clean
}

// blog.example.com → ['blog.example.com', 'example.com']: the zone is whichever one Cloudflare knows.
export function zoneCandidates(domain) {
  const labels = domain.split('.')
  const out = []
  for (let i = 0; i <= labels.length - 2; i++) out.push(labels.slice(i).join('.'))
  return out
}

// The apex and its www twin both serve the site; a subdomain serves only itself.
export function customDomainsFor(domain, zoneName) {
  if (domain === zoneName) return [domain, 'www.' + zoneName]
  if (domain === 'www.' + zoneName) return [domain, zoneName]
  return [domain]
}

export function runCommand(cmd, args, { cwd, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32'
    const child = spawn(win ? `${cmd}.cmd` : cmd, args, {
      cwd,
      shell: win,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      env: { WRANGLER_HIDE_BANNER: 'true', ...process.env },
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (d) => (stdout += d))
    child.stderr?.on('data', (d) => (stderr += d))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function wrangler(run, root, args, capture = false) {
  return run('npx', ['--yes', WRANGLER, ...args], { cwd: root, capture })
}

function parseJsonOutput(text) {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) throw new Error('no JSON in output')
  return JSON.parse(text.slice(start, end + 1))
}

async function authHeaders(run, root) {
  const res = await wrangler(run, root, ['auth', 'token', '--json'], true)
  let creds
  try {
    if (res.code !== 0) throw new Error(res.stderr.trim() || `exit code ${res.code}`)
    creds = parseJsonOutput(res.stdout)
  } catch (err) {
    throw new Error(`Couldn't read your Cloudflare login from wrangler (${err.message}).`)
  }
  if (creds.token) return { Authorization: `Bearer ${creds.token}` }
  if (creds.key && creds.email) return { 'X-Auth-Key': creds.key, 'X-Auth-Email': creds.email }
  throw new Error("Couldn't read your Cloudflare login from wrangler (unrecognized credentials).")
}

// Read-only Cloudflare API client on wrangler's login. OAuth tokens expire after about an
// hour, and waiting on nameservers can take longer, so a rejected token is fetched again once.
export function cloudflareApi(run, root, fetchImpl) {
  let headers = null
  return {
    async get(route) {
      for (let attempt = 0; ; attempt++) {
        headers ??= await authHeaders(run, root)
        const res = await fetchImpl(CF_API + route, { headers, signal: AbortSignal.timeout(20000) })
        if ((res.status === 401 || res.status === 403) && attempt === 0) {
          headers = null
          continue
        }
        const body = await res.json().catch(() => null)
        if (!res.ok || !body?.success) {
          const why = body?.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`
          throw new Error(`Cloudflare API request failed: ${why}`)
        }
        return body.result
      }
    },
  }
}

export async function findZone(api, domain) {
  for (const name of zoneCandidates(domain)) {
    const zones = await api.get(`/zones?name=${encodeURIComponent(name)}`)
    if (zones?.length) return zones[0]
  }
  return null
}

async function waitForActiveZone({ api, domain, log, open, sleep, pollMs }) {
  let state = null
  for (;;) {
    const zone = await findZone(api, domain)
    if (zone?.status === 'active') return zone
    const next = zone ? 'pending' : 'missing'
    if (next !== state) {
      state = next
      if (!zone) {
        const apex = domain.replace(/^www\./, '')
        log(`  ${domain} isn't in your Cloudflare account yet. Opening the Cloudflare dashboard:`)
        log(`    1. Click "Onboard a domain" and enter the domain you bought (${apex}).`)
        log(`    2. Pick the Free plan and continue through the DNS step.`)
        log(`    3. Come back here. Cloudflare will show you two nameservers; so will this window.`)
        log(`  (If it doesn't open: ${ONBOARD_URL})`)
        open(ONBOARD_URL)
        log(`  Waiting for ${apex} to show up in your account…`)
      } else {
        const ns = zone.name_servers || []
        log(`  ${zone.name} is in your Cloudflare account, waiting for its nameservers to switch over.`)
        log(`  Log in where you bought the domain, find its nameserver (NS) settings, and replace them with:`)
        for (const server of ns) log(`      ${server}`)
        log(`  This usually takes a few minutes, occasionally up to 24 hours. Leave this running, or`)
        log(`  stop with Ctrl+C and run the same command again later to pick up from here.`)
      }
    }
    await sleep(zone ? pollMs * 3 : pollMs)
  }
}

async function configureWrangler(root, { hosts, accountId }) {
  const file = path.join(root, 'wrangler.jsonc')
  const raw = await readFile(file, 'utf8')
  let cfg
  try {
    cfg = JSON.parse(raw)
  } catch {
    const routes = hosts.map((h) => `{ "pattern": "${h}", "custom_domain": true }`).join(', ')
    throw new Error(
      `Couldn't update wrangler.jsonc automatically (it has comments or isn't plain JSON).\n` +
        `Add these entries to it, then run this command again:\n` +
        `  "account_id": "${accountId}",\n  "routes": [${routes}]`
    )
  }
  const routes = Array.isArray(cfg.routes) ? cfg.routes : []
  const have = new Set(routes.map((r) => (typeof r === 'string' ? r : r?.pattern)))
  for (const host of hosts) if (!have.has(host)) routes.push({ pattern: host, custom_domain: true })
  cfg.routes = routes
  // Custom domains only attach to a Worker in the account that owns the zone. Pinning it also
  // keeps the editor's Publish button from stopping to ask which account to use.
  cfg.account_id = accountId
  // Serve only on the real domain (and don't stall on registering a workers.dev subdomain).
  if (cfg.workers_dev === undefined) cfg.workers_dev = false
  const next = JSON.stringify(cfg, null, 2) + '\n'
  if (next !== raw) await writeFile(file, next, 'utf8')
}

async function saveSiteSettings(configPath, changes) {
  const saved = JSON.parse(await readFile(configPath, 'utf8'))
  const next = { ...saved, ...changes }
  if (JSON.stringify(next) !== JSON.stringify(saved)) {
    await writeFile(configPath, JSON.stringify(next, null, 2) + '\n', 'utf8')
  }
}

export async function waitForSite({ url, expect, fetchImpl, sleep, now, timeoutMs, pollMs }) {
  const deadline = now() + timeoutMs
  let last = 'no response'
  for (;;) {
    try {
      const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) })
      const body = await res.text()
      if (res.ok && (!expect || body.includes(expect))) return { live: true }
      last = res.ok ? 'a different page is still being served' : `HTTP ${res.status}`
    } catch (err) {
      last = err.cause?.code || err.message
    }
    if (now() >= deadline) return { live: false, last }
    await sleep(pollMs)
  }
}

export async function goOnline(targetDir, opts = {}, deps = {}) {
  const {
    run = runCommand,
    fetchImpl = fetch,
    ask = null,
    log = console.log,
    open = () => {},
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = Date.now,
    pollMs = 10000,
    sitePollMs = 3000,
    siteTimeoutMs = 10 * 60 * 1000,
  } = deps
  const root = path.resolve(targetDir)

  const existing = await loadConfig(root)
  if (existing.detected === 'astro') {
    throw new Error(
      `${root} is an Astro project with its own build and deploy setup; "luna-editor online" only sets up standalone Luna Editor sites.`
    )
  }
  if (existing.publishCommand && !/\bwrangler\b/.test(existing.publishCommand)) {
    throw new Error(
      `This site already publishes with "${existing.publishCommand}". "luna-editor online" sets up Cloudflare hosting; ` +
        `clear "publishCommand" in luna-editor.json first if you want to switch.`
    )
  }

  let rawDomain = opts.domain || existing.domain
  if (!rawDomain) {
    if (!ask) throw new Error('Which domain should the site use? Pass it with --domain (e.g. --domain mycorner.net).')
    rawDomain = await ask('Which domain did you buy? (e.g. mycorner.net) ')
  }
  const domain = parseDomain(rawDomain)

  log(`\n[1/5] Preparing ${root}`)
  await initProject(root, { siteName: opts.siteName, cloudflare: true })
  let config = await loadConfig(root)
  await saveSiteSettings(config.configPath, {
    domain,
    publishCommand: config.publishCommand || PUBLISH_COMMAND,
  })
  log(`  Site files ready (domain: ${domain}).`)

  log('\n[2/5] Logging in to Cloudflare')
  const loggedIn = async () => (await wrangler(run, root, ['whoami', '--json'], true)).code === 0
  if (await loggedIn()) {
    log('  Already logged in.')
  } else {
    log("  Your browser will open. Log in, or sign up for a free account, then click Allow.")
    const login = await wrangler(run, root, ['login'])
    if (login.code !== 0 || !(await loggedIn())) {
      throw new Error('Cloudflare login did not finish. Run this command again to retry.')
    }
  }

  log(`\n[3/5] Connecting ${domain} to Cloudflare`)
  const api = cloudflareApi(run, root, fetchImpl)
  const zone = await waitForActiveZone({ api, domain, log, open, sleep, pollMs })
  const hosts = customDomainsFor(domain, zone.name)
  await configureWrangler(root, { hosts, accountId: zone.account.id })
  log(`  ${zone.name} is active. The site will be served at ${hosts.join(' and ')}.`)

  log('\n[4/5] Building and deploying')
  config = await loadConfig(root)
  const built = await buildSite(config)
  log(`  Built ${built.pageCount} page${built.pageCount === 1 ? '' : 's'} → ${config.outDir}`)
  log('  If it asks whether to replace existing DNS records, answer yes: they point to an old site or a parking page.')
  const deploy = await wrangler(run, root, ['deploy'])
  if (deploy.code !== 0) {
    throw new Error(
      'Deploying with wrangler failed (see its messages above). Fix the problem and run this command again; finished steps are skipped.'
    )
  }

  // The deploy is done; what's left is Cloudflare issuing the HTTPS certificate for the domain,
  // which takes a minute or two. Nothing here needs it, so this is checked in the background:
  // `live` resolves (true/false) once the site answers or the check gives up, and logs either way.
  const url = `https://${domain}/`
  log(`\n[5/5] Checking that ${url} comes up`)
  log('  New domains need a minute or two for the HTTPS certificate. No need to wait for it here.')
  const homeHtml = await readFile(path.join(config.outPath, 'index.html'), 'utf8').catch(() => '')
  const expect = homeHtml.match(/<title>[^<]*<\/title>/)?.[0] || null
  const live = waitForSite({ url, expect, fetchImpl, sleep, now, timeoutMs: siteTimeoutMs, pollMs: sitePollMs }).then(
    (site) => {
      if (site.live) {
        log(`\n  ${url} is live!\n`)
      } else {
        log(`\n  ${url} isn't reachable yet (${site.last}). The deploy went through, so it should appear on its own;`)
        log('  certificates for new domains occasionally take up to 15 minutes.\n')
      }
      return site.live
    },
    () => false
  )

  return { config: await loadConfig(root), domain, url, live }
}
