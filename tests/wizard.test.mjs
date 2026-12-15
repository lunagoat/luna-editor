import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { initProject } from '../lib/config.mjs'
import { knownSites, rememberSite, runWizard } from '../lib/wizard.mjs'

async function tempHome(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'luna-wizard-test-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}

// Plays the person at the keyboard: each question takes the next scripted answer.
function scripted(home, answers, { siteUp = false } = {}) {
  const transcript = []
  const onlineCalls = []
  const io = {
    bold: (s) => s,
    dim: (s) => s,
    say: (line = '') => transcript.push(line),
    async line(question) {
      transcript.push(question)
      if (!answers.length) throw new Error(`Unexpected question: ${question}\n---\n${transcript.join('\n')}`)
      const answer = answers.shift()
      transcript.push('> ' + answer)
      return answer
    },
  }
  const deps = {
    io,
    home,
    cwd: home,
    registry: path.join(home, '.config', 'luna-editor', 'sites.json'),
    probe: async () => ({ up: siteUp }),
    online: async (root, opts) => {
      onlineCalls.push({ root, ...opts })
      const { config } = await initProject(root, { siteName: opts.siteName })
      return { config, url: `https://${opts.domain}/`, live: true }
    },
  }
  const text = () => transcript.join('\n')
  return { deps, onlineCalls, text, answersLeft: () => answers.length }
}

test('new domain: a few questions, sensible defaults, then online', async (t) => {
  const home = await tempHome(t)
  const s = scripted(home, ['1', 'https://MyCorner.net/', '', '', ''])
  const result = await runWizard(s.deps)

  const root = path.join(home, 'websites', 'mycorner.net')
  assert.deepEqual(result, { root })
  assert.deepEqual(s.onlineCalls, [{ root, domain: 'mycorner.net', siteName: 'Mycorner' }])
  assert.match(s.text(), /Where should its files go on this computer\? \[~\/websites\/mycorner\.net\]/)
  assert.match(s.text(), /Address: +https:\/\/mycorner\.net/)
  assert.equal(s.answersLeft(), 0)
  assert.deepEqual((await knownSites(s.deps.registry)).map((x) => x.root), [root])
})

test('bad answers are explained and asked again', async (t) => {
  const home = await tempHome(t)
  const s = scripted(home, ['9', 'one', '1', 'my corner', 'mycorner.net', '~/sites/corner', 'My Corner', 'maybe', 'y'])
  const result = await runWizard(s.deps)
  assert.equal(result.root, path.join(home, 'sites', 'corner'))
  assert.equal(s.onlineCalls[0].siteName, 'My Corner')
  assert.match(s.text(), /Please type a number from 1 to 4/)
  assert.match(s.text(), /"my corner" doesn't look like a domain/)
  assert.match(s.text(), /Please answer y or n/)
})

test('saying no to the plan changes nothing', async (t) => {
  const home = await tempHome(t)
  const s = scripted(home, ['1', 'mycorner.net', '', '', 'n'])
  assert.equal(await runWizard(s.deps), null)
  assert.equal(s.onlineCalls.length, 0)
  await assert.rejects(readFile(path.join(home, 'websites', 'mycorner.net', 'site.json')))
})

test('domain already in use: keep the old site and use a subdomain', async (t) => {
  const home = await tempHome(t)
  // used-domain → domain → subdomain → "shrine" → brand-new site (no known sites) → folder → name → go
  const s = scripted(home, ['2', 'www.mycorner.net', '2', 'shrine', '1', '', 'Shrine', ''], { siteUp: true })
  const result = await runWizard(s.deps)
  assert.equal(s.onlineCalls[0].domain, 'shrine.mycorner.net')
  assert.equal(result.root, path.join(home, 'websites', 'shrine.mycorner.net'))
  assert.match(s.text(), /is showing something right now/)
})

test('domain already in use: replace it with a site this computer already has', async (t) => {
  const home = await tempHome(t)
  const existing = path.join(home, 'old-zone')
  await initProject(existing, { siteName: 'Old Zone' })
  const s = scripted(home, ['2', 'mycorner.net', '1', '1', ''], { siteUp: true })
  await rememberSite(existing, s.deps.registry)

  const result = await runWizard(s.deps)
  assert.deepEqual(result, { root: existing })
  assert.deepEqual(s.onlineCalls, [{ root: existing, domain: 'mycorner.net', siteName: undefined }])
  assert.match(s.text(), /1\) Old Zone +\(not online yet · ~\/old-zone\)/)
  assert.match(s.text(), /replace the old DNS records\. Answer yes/)
  assert.match(s.text(), /Address: +https:\/\/mycorner\.net +\(replaces what's there now\)/)
})

test('keep working: online sites just open; offline ones can go online, or not', async (t) => {
  const home = await tempHome(t)
  const live = path.join(home, 'live')
  await initProject(live, { siteName: 'Live One', domain: 'live.example', publishCommand: 'npx --yes wrangler@4 deploy' })
  const draft = path.join(home, 'draft')
  await initProject(draft, { siteName: 'Draft' })

  let s = scripted(home, ['3', '1'])
  await rememberSite(draft, s.deps.registry)
  await rememberSite(live, s.deps.registry) // most recent first
  assert.deepEqual(await runWizard(s.deps), { root: live })
  assert.match(s.text(), /Live One +\(live\.example · ~\/live\)/)
  assert.match(s.text(), /publishes to https:\/\/live\.example/)
  assert.equal(s.onlineCalls.length, 0)

  s = scripted(home, ['3', '2', ''])
  assert.deepEqual(await runWizard(s.deps), { root: draft })
  assert.match(s.text(), /"Draft" isn't online yet/)
  assert.equal(s.onlineCalls.length, 0)

  s = scripted(home, ['3', '1', 'y', 'draft.example', '']) // Draft is now the most recent
  await runWizard(s.deps)
  assert.deepEqual(s.onlineCalls, [{ root: draft, domain: 'draft.example', siteName: undefined }])
})

test('keep working: a folder from elsewhere must actually be a website', async (t) => {
  const home = await tempHome(t)
  await mkdir(path.join(home, 'photos'))
  const real = path.join(home, 'copied-site')
  await initProject(real, { siteName: 'Copied' })
  const s = scripted(home, ['3', '~/photos', '~/copied-site', ''])
  assert.deepEqual(await runWizard(s.deps), { root: real })
  assert.match(s.text(), /no Luna Editor website in that folder.*copy its whole folder/)
})

test('just trying it out builds a local site without touching domains', async (t) => {
  const home = await tempHome(t)
  await mkdir(path.join(home, 'websites', 'my-weird-site'), { recursive: true })
  await writeFile(path.join(home, 'websites', 'my-weird-site', 'notes.txt'), 'hi')
  // default folder has other files → decline → pick another
  const s = scripted(home, ['4', '', '', '', '~/websites/weird'])
  const result = await runWizard(s.deps)
  assert.equal(result.root, path.join(home, 'websites', 'weird'))
  assert.equal(s.onlineCalls.length, 0)
  assert.match(s.text(), /already has other files in it/)
  const built = await readFile(path.join(result.root, 'dist', 'index.html'), 'utf8')
  assert.match(built, /My Weird Site/)
})

test('after an update: open editors are reported, and "nothing else" ends it', async (t) => {
  const home = await tempHome(t)
  const s = scripted(home, ['5'])
  s.deps.updated = true
  s.deps.findEditors = async () => [
    { port: 4397, siteName: 'Bat Cave', switchesItself: true },
    { port: 4398, siteName: 'Old Zone', switchesItself: false },
  ]
  assert.equal(await runWizard(s.deps), null)
  assert.match(s.text(), /"Bat Cave" is open and switches to the new version by itself/)
  assert.match(s.text(), /"Old Zone" \(localhost:4398\) was started before this update\. Close it/)
  assert.match(s.text(), /Anything else\?/)
  assert.match(s.text(), /5\) Nothing else for now/)
  assert.doesNotMatch(s.text(), /Luna Editor setup/)
})
