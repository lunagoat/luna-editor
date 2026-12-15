import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  ONBOARD_URL,
  PUBLISH_COMMAND,
  customDomainsFor,
  goOnline,
  parseDomain,
  zoneCandidates,
} from '../lib/online.mjs'

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'luna-online-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
const ok = (result) => json({ success: true, errors: [], result })

// A pretend Cloudflare: wrangler on the command line, the zones API and the live site over fetch.
function fakeCloudflare({ loggedIn = true, zones = () => [], site = null, expireFirstToken = false } = {}) {
  const calls = { run: [], api: [], opened: [], logs: [], tokens: 0 }
  let session = loggedIn
  let deployedHtml = null
  const run = async (cmd, args, { cwd, capture }) => {
    assert.equal(cmd, 'npx')
    const sub = args.slice(2).join(' ')
    calls.run.push({ sub, capture: Boolean(capture) })
    if (sub === 'whoami --json') return { code: session ? 0 : 1, stdout: JSON.stringify({ loggedIn: session }), stderr: '' }
    if (sub === 'login') {
      session = true
      return { code: 0, stdout: '', stderr: '' }
    }
    if (sub === 'auth token --json') {
      calls.tokens++
      return { code: 0, stdout: `banner\n${JSON.stringify({ type: 'oauth', token: 'tok' + calls.tokens })}\n`, stderr: '' }
    }
    if (sub === 'deploy') {
      calls.deployConfig = JSON.parse(await readFile(path.join(cwd, 'wrangler.jsonc'), 'utf8'))
      deployedHtml = await readFile(path.join(cwd, 'dist', 'index.html'), 'utf8')
      return { code: 0, stdout: '', stderr: '' }
    }
    throw new Error('unexpected command: ' + sub)
  }
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url)
    if (u.hostname === 'api.cloudflare.com') {
      const auth = init.headers?.Authorization
      calls.api.push({ path: u.pathname + u.search, auth })
      if (expireFirstToken && auth === 'Bearer tok1') return json({ success: false, errors: [{ message: 'expired' }] }, 403)
      const name = u.searchParams.get('name')
      return ok(zones(name, calls.api.length))
    }
    if (site) return site(u, deployedHtml)
    return new Response(deployedHtml ?? 'parked', { status: deployedHtml ? 200 : 404 })
  }
  const deps = {
    run,
    fetchImpl,
    log: (line) => calls.logs.push(line),
    open: (url) => calls.opened.push(url),
    sleep: async () => {},
    pollMs: 1,
  }
  return { calls, deps }
}

const activeZone = (name, extra = {}) => ({ id: 'z1', name, status: 'active', account: { id: 'acct123' }, ...extra })

test('parseDomain accepts what people paste and rejects non-domains', () => {
  assert.equal(parseDomain('  https://MyCorner.net/about?x=1 '), 'mycorner.net')
  assert.equal(parseDomain('www.mycorner.net.'), 'www.mycorner.net')
  assert.equal(parseDomain('xn--bcher-kva.example'), 'xn--bcher-kva.example')
  for (const bad of ['', 'localhost', 'my corner.net', '-bad.com', 'example.c']) {
    assert.throws(() => parseDomain(bad), /doesn't look like a domain/)
  }
  assert.deepEqual(zoneCandidates('blog.mycorner.net'), ['blog.mycorner.net', 'mycorner.net'])
  assert.deepEqual(customDomainsFor('mycorner.net', 'mycorner.net'), ['mycorner.net', 'www.mycorner.net'])
  assert.deepEqual(customDomainsFor('www.mycorner.net', 'mycorner.net'), ['www.mycorner.net', 'mycorner.net'])
  assert.deepEqual(customDomainsFor('blog.mycorner.net', 'mycorner.net'), ['blog.mycorner.net'])
})

test('domain already on Cloudflare: fresh folder goes straight to a verified live site', async (t) => {
  const dir = await tempDir(t)
  const { calls, deps } = fakeCloudflare({
    loggedIn: false,
    zones: (name) => (name === 'mycorner.net' ? [activeZone('mycorner.net')] : []),
  })

  const result = await goOnline(dir, { domain: 'https://MyCorner.net', siteName: 'My Corner' }, deps)

  assert.equal(await result.live, true)
  assert.equal(result.url, 'https://mycorner.net/')
  assert.deepEqual(
    calls.run.map((c) => c.sub),
    ['whoami --json', 'login', 'whoami --json', 'auth token --json', 'deploy']
  )
  assert.equal(calls.run.find((c) => c.sub === 'login').capture, false, 'login runs in the terminal')
  assert.equal(calls.run.find((c) => c.sub === 'deploy').capture, false, 'deploy runs in the terminal')
  assert.deepEqual(calls.opened, [], 'no dashboard detour when the zone is already active')

  const saved = JSON.parse(await readFile(path.join(dir, 'luna-editor.json'), 'utf8'))
  assert.equal(saved.siteName, 'My Corner')
  assert.equal(saved.domain, 'mycorner.net')
  assert.equal(saved.publishCommand, PUBLISH_COMMAND)
  assert.equal(result.config.canPublish, true)

  assert.deepEqual(calls.deployConfig.routes, [
    { pattern: 'mycorner.net', custom_domain: true },
    { pattern: 'www.mycorner.net', custom_domain: true },
  ])
  assert.equal(calls.deployConfig.account_id, 'acct123')
  assert.equal(calls.deployConfig.workers_dev, false)
  assert.equal(calls.deployConfig.main, 'media-worker.mjs')
  assert.equal(calls.deployConfig.assets.directory, './dist')

  // Re-running is a no-op apart from redeploying: nothing duplicated, nothing rewritten.
  const before = await readFile(path.join(dir, 'wrangler.jsonc'), 'utf8')
  const again = await goOnline(dir, {}, deps)
  assert.equal(again.domain, 'mycorner.net', 'domain is remembered from luna-editor.json')
  assert.equal(await readFile(path.join(dir, 'wrangler.jsonc'), 'utf8'), before)
})

test('domain bought elsewhere: opens onboarding, shows nameservers, waits until active', async (t) => {
  const dir = await tempDir(t)
  const pending = { id: 'z1', name: 'mycorner.net', status: 'pending', account: { id: 'acct123' }, name_servers: ['ada.ns.cloudflare.com', 'bob.ns.cloudflare.com'] }
  // Lookups 1-2 (www.mycorner.net, mycorner.net) find nothing; then pending for a while; then active.
  let round = 0
  const { calls, deps } = fakeCloudflare({
    expireFirstToken: true,
    zones: (name) => {
      if (name !== 'mycorner.net') return []
      round++
      if (round <= 2) return []
      if (round <= 4) return [pending]
      return [{ ...pending, status: 'active' }]
    },
  })

  const result = await goOnline(dir, { domain: 'www.mycorner.net' }, deps)

  assert.equal(await result.live, true)
  assert.deepEqual(calls.opened, [ONBOARD_URL])
  const logs = calls.logs.join('\n')
  assert.match(logs, /Onboard a domain/)
  assert.match(logs, /ada\.ns\.cloudflare\.com\n.*bob\.ns\.cloudflare\.com/)
  assert.equal(logs.match(/Onboard a domain/g).length, 1, 'instructions are not repeated on every poll')
  assert.equal(logs.match(/ada\.ns/g).length, 1)
  assert.equal(calls.tokens, 2, 'a rejected token is refreshed once')
  assert.deepEqual(
    calls.deployConfig.routes.map((r) => r.pattern),
    ['www.mycorner.net', 'mycorner.net']
  )
})

test('subdomain sites get only their own hostname', async (t) => {
  const dir = await tempDir(t)
  const { calls, deps } = fakeCloudflare({ zones: (name) => (name === 'mycorner.net' ? [activeZone('mycorner.net')] : []) })
  await goOnline(dir, { domain: "shrine.mycorner.net" }, deps)
  assert.deepEqual(calls.deployConfig.routes, [{ pattern: 'shrine.mycorner.net', custom_domain: true }])
  assert.deepEqual(
    calls.api.map((c) => c.path),
    ['/client/v4/zones?name=shrine.mycorner.net', '/client/v4/zones?name=mycorner.net']
  )
})

test('does not wait for the site to come up: the check carries on in the background', async (t) => {
  const dir = await tempDir(t)
  let release
  const certificateReady = new Promise((resolve) => (release = resolve))
  const { calls, deps } = fakeCloudflare({
    zones: (name) => (name === 'mycorner.net' ? [activeZone('mycorner.net')] : []),
    site: async (u, html) => {
      await certificateReady
      return new Response(html, { status: 200 })
    },
  })
  const result = await goOnline(dir, { domain: 'mycorner.net' }, deps)
  assert.equal(result.url, 'https://mycorner.net/')
  assert.doesNotMatch(calls.logs.join('\n'), /is live/)
  release()
  assert.equal(await result.live, true)
  assert.match(calls.logs.join('\n'), /https:\/\/mycorner\.net\/ is live!/)
})

test('reports a site that is deployed but not reachable yet without failing', async (t) => {
  const dir = await tempDir(t)
  let clock = 0
  const { calls, deps } = fakeCloudflare({
    zones: (name) => (name === 'mycorner.net' ? [activeZone('mycorner.net')] : []),
    site: () => {
      throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } })
    },
  })
  const result = await goOnline(dir, { domain: 'mycorner.net' }, {
    ...deps,
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    siteTimeoutMs: 50,
  })
  assert.equal(await result.live, false)
  assert.match(calls.logs.join('\n'), /isn't reachable yet \(ENOTFOUND\)/)
})

test('a parked page at the domain does not count as live', async (t) => {
  const dir = await tempDir(t)
  let clock = 0
  const { deps } = fakeCloudflare({
    zones: (name) => (name === 'mycorner.net' ? [activeZone('mycorner.net')] : []),
    site: () => new Response('<title>Domain parked</title>', { status: 200 }),
  })
  const result = await goOnline(dir, { domain: 'mycorner.net' }, {
    ...deps,
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    siteTimeoutMs: 20,
  })
  assert.equal(await result.live, false)
})

test('refuses sites that already publish elsewhere, failed deploys, and a missing domain', async (t) => {
  const dir = await tempDir(t)
  await writeFile(path.join(dir, 'luna-editor.json'), JSON.stringify({ publishCommand: 'neocities push dist' }))
  const { deps } = fakeCloudflare({ zones: () => [activeZone('mycorner.net')] })
  await assert.rejects(goOnline(dir, { domain: 'mycorner.net' }, deps), /already publishes with "neocities push dist"/)

  const dir2 = await tempDir(t)
  await assert.rejects(goOnline(dir2, {}, deps), /Pass it with --domain/)
  await assert.rejects(goOnline(dir2, {}, { ...deps, ask: async () => 'not a domain' }), /doesn't look like a domain/)

  const failing = fakeCloudflare({ zones: () => [activeZone('mycorner.net')] })
  const run = async (cmd, args, o) => (args.includes('deploy') ? { code: 1, stdout: '', stderr: '' } : failing.deps.run(cmd, args, o))
  await assert.rejects(goOnline(dir2, { domain: 'mycorner.net' }, { ...failing.deps, run }), /Deploying with wrangler failed/)
})
