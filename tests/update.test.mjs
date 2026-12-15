import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { initProject, loadConfig } from '../lib/config.mjs'
import { startServer } from '../lib/server.mjs'
import { findOpenEditors } from '../lib/wizard.mjs'

const execFileAsync = promisify(execFile)
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SOURCE_ITEMS = ['package.json', 'package-lock.json', 'LICENSE', 'README.md', 'install.sh', 'bin', 'editor', 'lib', 'src', 'templates']
const { version: CURRENT_VERSION } = JSON.parse(await readFile(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'))

async function sandbox(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'luna-update-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function waitForOutput(child, pattern, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${pattern}. Output:\n${out}`)), timeoutMs)
    const onData = (chunk) => {
      out += chunk
      const match = out.match(pattern)
      if (match) {
        clearTimeout(timer)
        resolve(match)
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
  })
}

async function editorConfig(port) {
  const res = await fetch(`http://127.0.0.1:${port}/editor/config`)
  return res.json()
}

test('re-running the installer updates Luna Editor in place, and an open editor switches to the new version', async (t) => {
  const box = await sandbox(t)
  const installDir = path.join(box, 'share', 'luna-editor')
  const binDir = path.join(box, 'bin')
  const site = path.join(box, 'my-weird-site')
  const launcher = path.join(binDir, 'luna-editor')

  await execFileAsync('sh', [path.join(PACKAGE_ROOT, 'install.sh'), site, '--install-dir', installDir, '--bin-dir', binDir])
  assert.match(await readFile(path.join(installDir, '.installed'), 'utf8'), /\S/)
  assert.match(await readFile(launcher, 'utf8'), new RegExp(`export LUNA_EDITOR_BIN_DIR="${binDir}"`))

  // Open the editor the normal way, through the installed command.
  // Its own config folder, so the site it remembers doesn't land in this computer's real list.
  const env = { ...process.env, XDG_CONFIG_HOME: path.join(box, 'config') }
  const editor = spawn(launcher, [site, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'], env })
  t.after(() => editor.kill('SIGKILL'))
  const [, port] = await waitForOutput(editor, /Editor: +http:\/\/localhost:(\d+)\/editor/)
  const before = await editorConfig(port)
  assert.equal(before.version, CURRENT_VERSION)
  assert.match(before.bootId, /^[0-9a-f]{16}$/)
  const siteJson = await readFile(path.join(site, 'site.json'), 'utf8')

  // A "newer release": this checkout with a bumped version number.
  const release = path.join(box, 'release')
  for (const item of SOURCE_ITEMS) await cp(path.join(PACKAGE_ROOT, item), path.join(release, item), { recursive: true })
  const pkg = JSON.parse(await readFile(path.join(release, 'package.json'), 'utf8'))
  await writeFile(path.join(release, 'package.json'), JSON.stringify({ ...pkg, version: '9.9.9-test' }, null, 2))

  const switched = waitForOutput(editor, /Now running Luna Editor 9\.9\.9-test at http:\/\/localhost:(\d+)\/editor/)
  const { stdout } = await execFileAsync('sh', [path.join(release, 'install.sh'), '--install-dir', installDir, '--bin-dir', binDir, '--no-setup'])
  assert.match(stdout, new RegExp(`Updating Luna Editor in .* \\(you have version ${CURRENT_VERSION.replace(/\./g, '\\.')}\\)`))
  assert.match(stdout, new RegExp(`Updated Luna Editor from version ${CURRENT_VERSION.replace(/\./g, '\\.')} to 9\\.9\\.9-test`))
  assert.match(stdout, /Your websites were not changed/)

  // Same terminal, same port, new code.
  const [, newPort] = await switched
  assert.equal(newPort, port)
  const after = await editorConfig(port)
  assert.equal(after.version, '9.9.9-test')
  assert.notEqual(after.bootId, before.bootId)

  assert.equal(await readFile(path.join(site, 'site.json'), 'utf8'), siteJson, 'the website is untouched')
  assert.deepEqual(await readdir(path.dirname(installDir)), ['luna-editor'], 'no staging or old copies left behind')

  // Ctrl+C still stops it cleanly.
  const exited = new Promise((resolve) => editor.once('exit', resolve))
  editor.kill('SIGINT')
  assert.equal(await exited, 0)
})

test('the installer refuses to replace folders that are not a Luna Editor install', async (t) => {
  const box = await sandbox(t)
  const install = (dir) =>
    execFileAsync('sh', [path.join(PACKAGE_ROOT, 'install.sh'), '--install-dir', dir, '--bin-dir', path.join(box, 'bin'), '--no-setup'])

  const photos = path.join(box, 'photos')
  await mkdir(photos)
  await writeFile(path.join(photos, 'cat.jpg'), 'meow')
  await assert.rejects(install(photos), /not a Luna Editor install, so it was left alone/)
  assert.deepEqual(await readdir(photos), ['cat.jpg'])

  const checkout = path.join(box, 'checkout')
  for (const item of ['package.json', 'bin']) await cp(path.join(PACKAGE_ROOT, item), path.join(checkout, item), { recursive: true })
  await mkdir(path.join(checkout, '.git'))
  await assert.rejects(install(checkout), /is a git checkout of Luna Editor\. Update it with "git pull"/)
  assert.deepEqual((await readdir(checkout)).sort(), ['.git', 'bin', 'package.json'])
  assert.deepEqual((await readdir(box)).sort(), ['checkout', 'photos'], 'nothing staged or left behind')
})

test('"luna-editor update" from a git checkout points to git pull instead', async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [path.join(PACKAGE_ROOT, 'bin', 'luna-editor.mjs'), 'update']),
    /git checkout\. Update it with "git pull" instead/
  )
})

test('open editors can be found, and say whether they switch versions by themselves', async (t) => {
  const box = await sandbox(t)
  const { config } = await initProject(box, { siteName: 'Found Me' })
  const running = await startServer(await loadConfig(config.root), { port: 0 })
  t.after(() => running.close())
  const nothing = await startServer(await loadConfig(config.root), { port: 0 })
  await nothing.close()

  const editors = await findOpenEditors(fetch, [running.port, nothing.port])
  assert.deepEqual(editors, [{ port: running.port, siteName: 'Found Me', switchesItself: true }])
})
