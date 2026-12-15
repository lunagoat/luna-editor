import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { buildSite } from '../lib/build.mjs'
import { initProject, loadConfig } from '../lib/config.mjs'
import { startServer } from '../lib/server.mjs'
import { autoMobile, mobileOrder, renderLayers, starter } from '../src/render.js'

const execFileAsync = promisify(execFile)
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))

async function exists(p) {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

test('standalone server enforces optimistic concurrency, serves editor/vendor assets, uploads, and builds static site', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'luna-editor-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const { config } = await initProject(dir, { siteName: 'Weird Zone', domain: 'weirdzone.example' })
  const running = await startServer(config, { port: 0 })
  t.after(() => running.close())

  const base = `http://localhost:${running.port}`

  // Editor HTML, assets, vendor Quill, and config endpoint all load
  const editorHtml = await fetch(`${base}/editor`)
  assert.equal(editorHtml.status, 200)
  assert.match(await editorHtml.text(), /\/editor\/vendor\/quill\.core\.css/)

  const quillJs = await fetch(`${base}/editor/vendor/quill.js`)
  assert.equal(quillJs.status, 200)
  assert.ok((await quillJs.text()).length > 10000)

  const cfgRes = await fetch(`${base}/editor/config`)
  assert.equal(cfgRes.status, 200)
  const cfg = await cfgRes.json()
  assert.equal(cfg.siteName, 'Weird Zone')
  assert.equal(cfg.domain, 'weirdzone.example')
  assert.equal(cfg.canPublish, false)

  // A new site is one blank white home page
  const homeRes = await fetch(`${base}/`)
  assert.equal(homeRes.status, 200)
  const homeHtml = await homeRes.text()
  assert.match(homeHtml, /<title>Weird Zone<\/title>/)
  assert.match(homeHtml, /<body style="background-color:#ffffff">/)
  const starterDraft = await (await fetch(`${base}/editor/data`)).json()
  assert.deepEqual([starterDraft.items, starterDraft.pages], [[], []])
  assert.equal((await fetch(`${base}/about`)).status, 404)

  // Upload a tiny valid 1x1 PNG image and verify unused upload filtering on build
  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  )
  const upload1 = await fetch(`${base}/editor/upload`, {
    method: 'POST',
    headers: { 'X-Luna': '1', Origin: base },
    body: pngBytes,
  })
  assert.equal(upload1.status, 200)
  const { url: imgUrl } = await upload1.json()
  assert.match(imgUrl, /^\/uploads\/[a-f0-9]{24}\.png$/)

  // Upload a second PNG that stays unused
  const unusedPng = Buffer.concat([pngBytes, Buffer.from('extra')])
  const upload2 = await fetch(`${base}/editor/upload`, {
    method: 'POST',
    headers: { 'X-Luna': '1', Origin: base },
    body: unusedPng,
  })
  assert.equal(upload2.status, 200)
  const { url: unusedUrl } = await upload2.json()

  // ETag & concurrent save checks
  const firstRes = await fetch(`${base}/editor/data`)
  const firstTag = firstRes.headers.get('etag')
  const draft = await firstRes.json()
  assert.ok(firstTag)

  // Missing If-Match -> 428
  const missingTag = await fetch(`${base}/editor/data`, {
    method: 'POST',
    headers: { 'X-Luna': '1', Origin: base },
    body: JSON.stringify(draft),
  })
  assert.equal(missingTag.status, 428)

  // Concurrent saves with same ETag -> exactly one 200 and one 412
  const updatedA = {
    ...draft,
    title: 'Updated A',
    items: [...draft.items, { type: 'image', src: imgUrl, alt: 'pixel', x: 50, y: 50, w: 10, h: 10 }],
  }
  const updatedB = { ...draft, title: 'Updated B' }

  const [resA, resB] = await Promise.all(
    [updatedA, updatedB].map((payload) =>
      fetch(`${base}/editor/data`, {
        method: 'POST',
        headers: { 'X-Luna': '1', Origin: base, 'If-Match': firstTag },
        body: JSON.stringify(payload),
      })
    )
  )
  assert.deepEqual([resA.status, resB.status].sort(), [200, 412])

  // Stale tag cannot publish/build
  const stalePub = await fetch(`${base}/editor/publish`, {
    method: 'POST',
    headers: { 'X-Luna': '1', Origin: base, 'If-Match': firstTag },
    body: cfg.confirmToken,
  })
  assert.equal(stalePub.status, 412)

  // Save updatedA with fresh tag and verify dist/ contains used image and omits unused image
  const latestRes = await fetch(`${base}/editor/data`)
  const latestTag = latestRes.headers.get('etag')
  const saveOk = await fetch(`${base}/editor/data`, {
    method: 'POST',
    headers: { 'X-Luna': '1', Origin: base, 'If-Match': latestTag },
    body: JSON.stringify(updatedA),
  })
  assert.equal(saveOk.status, 200)
  const freshTag = saveOk.headers.get('etag')

  // Trigger static build via /editor/publish
  const buildRes = await fetch(`${base}/editor/publish`, {
    method: 'POST',
    headers: { 'X-Luna': '1', Origin: base, 'If-Match': freshTag },
    body: cfg.confirmToken,
  })
  assert.equal(buildRes.status, 200)
  const buildJson = await buildRes.json()
  assert.equal(buildJson.built, true)

  assert.equal(await exists(path.join(dir, 'dist', 'index.html')), true)
  assert.equal(await exists(path.join(dir, 'dist', 'assets', 'site.css')), true)
  assert.equal(await exists(path.join(dir, 'dist', 'assets', 'dropdowns.js')), true)
  assert.equal(await exists(path.join(dir, 'dist', imgUrl.slice(1))), true)
  assert.equal(await exists(path.join(dir, 'dist', unusedUrl.slice(1))), false)
  // Unused upload is still preserved locally for undo
  assert.equal(await exists(path.join(dir, 'uploads', path.basename(unusedUrl))), true)

  // HTTP Range requests work on /uploads/
  const rangeRes = await fetch(`${base}${imgUrl}`, { headers: { Range: 'bytes=0-7' } })
  assert.equal(rangeRes.status, 206)
  assert.equal(rangeRes.headers.get('content-range'), `bytes 0-7/${pngBytes.length}`)
  assert.equal((await rangeRes.arrayBuffer()).byteLength, 8)
})

test('auto-detects existing Astro/LunaWiki directory layout without modifying it', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'luna-astro-compat-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  await mkdir(path.join(dir, 'src'), { recursive: true })
  await mkdir(path.join(dir, 'public', 'uploads'), { recursive: true })
  await writeFile(path.join(dir, 'src', 'site.json'), JSON.stringify({ background: '#000000', items: [], pages: [] }))
  await writeFile(path.join(dir, 'wrangler.jsonc'), JSON.stringify({ routes: [{ pattern: 'mysite.net' }] }))

  const config = await loadConfig(dir)
  assert.equal(config.detected, 'astro')
  assert.equal(config.dataFile, 'src/site.json')
  assert.equal(config.uploadsDir, 'public/uploads')
  assert.equal(config.domain, 'mysite.net')
  assert.equal(config.autoBuild, false)
})

test('install.sh installs CLI and initializes a target website directory cleanly', async (t) => {
  const sandbox = await mkdtemp(path.join(tmpdir(), 'luna-install-test-'))
  t.after(() => rm(sandbox, { recursive: true, force: true }))

  const installDir = path.join(sandbox, 'share', 'luna-editor')
  const binDir = path.join(sandbox, 'bin')
  const websiteDir = path.join(sandbox, 'my-weird-site')

  await execFileAsync('sh', [
    path.join(PACKAGE_ROOT, 'install.sh'),
    websiteDir,
    '--name',
    'Cool Shrine',
    '--install-dir',
    installDir,
    '--bin-dir',
    binDir,
  ])

  assert.equal(await exists(path.join(binDir, 'luna-editor')), true)
  assert.equal(await exists(path.join(websiteDir, 'luna-editor.json')), true)
  assert.equal(await exists(path.join(websiteDir, 'site.json')), true)
  assert.equal(await exists(path.join(websiteDir, 'dist', 'index.html')), true)

  const html = await readFile(path.join(websiteDir, 'dist', 'index.html'), 'utf8')
  assert.match(html, /Cool Shrine/)

  // Also test running the installed CLI's build command
  const { stdout } = await execFileAsync(path.join(binDir, 'luna-editor'), ['build', websiteDir])
  assert.match(stdout, /Built 1 page /)
})

test('phone layout preserves manual positions and can be toggled without losing them', () => {
  const page = starter('example', 'Example')
  assert.equal(autoMobile(page), true)
  delete page.autoMobile
  assert.equal(autoMobile(page), true)
  page.items[0].mobile.x = 28
  assert.equal(autoMobile(page), false)
  const manual = renderLayers(page)
  page.autoMobile = true
  assert.match(renderLayers(page), /class="autoStack"/)
  page.autoMobile = false
  assert.equal(renderLayers(page), manual)
})

test('reading order groups columns with captions below a shared heading', () => {
  const page = [
    { type: 'image', x: 75, y: 30, w: 40, h: 35 },
    { type: 'text', x: 25, y: 55, w: 40, size: 14 },
    { type: 'image', x: 25, y: 30, w: 40, h: 35 },
    { type: 'text', x: 50, y: 5, w: 90, size: 36 },
    { type: 'text', x: 75, y: 55, w: 40, size: 14 },
  ]
  assert.deepEqual(mobileOrder(page), [3, 2, 1, 0, 4])
})
