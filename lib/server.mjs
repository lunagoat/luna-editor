import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { validSlug } from '../src/render.js'
import { buildSite, renderHtmlPage } from './build.mjs'
import { CONFIG_FILENAME, loadConfig } from './config.mjs'

const require = createRequire(import.meta.url)
const execFileAsync = promisify(execFile)

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url))
const EDITOR_DIR = path.join(PACKAGE_ROOT, 'editor')
const SRC_DIR = path.join(PACKAGE_ROOT, 'src')
// Read once at startup: after an update the files on disk are newer than the running code.
const VERSION = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')).version

const MAX_JSON = 2 * 1024 * 1024
const MAX_IMAGE = 8 * 1024 * 1024
const MAX_VIDEO = 25 * 1024 * 1024
const MAX_PDF = 20 * 1024 * 1024

const EDITOR_STATIC = {
  '/editor': [EDITOR_DIR, 'index.html', 'text/html; charset=utf-8'],
  '/editor/': [EDITOR_DIR, 'index.html', 'text/html; charset=utf-8'],
  '/editor/app.js': [EDITOR_DIR, 'app.js', 'text/javascript; charset=utf-8'],
  '/editor/style.css': [EDITOR_DIR, 'style.css', 'text/css; charset=utf-8'],
  '/editor/src/render.js': [SRC_DIR, 'render.js', 'text/javascript; charset=utf-8'],
  '/editor/src/site.css': [SRC_DIR, 'site.css', 'text/css; charset=utf-8'],
  '/editor/src/dropdowns.js': [SRC_DIR, 'dropdowns.js', 'text/javascript; charset=utf-8'],
  '/editor/src/text-effects.js': [SRC_DIR, 'text-effects.js', 'text/javascript; charset=utf-8'],
  '/editor/src/import-text.js': [SRC_DIR, 'import-text.js', 'text/javascript; charset=utf-8'],
  '/editor/src/rich-editor.js': [SRC_DIR, 'rich-editor.js', 'text/javascript; charset=utf-8'],
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
}

function resolveQuillFile(filename) {
  try {
    return require.resolve(`quill/dist/${filename}`)
  } catch {
    return path.join(PACKAGE_ROOT, 'node_modules', 'quill', 'dist', filename)
  }
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.statusCode = status
  res.setHeader('Content-Type', type)
  res.setHeader('Cache-Control', 'no-store')
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

const LOOPBACK_ADDR = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const LOOPBACK_HOST = new Set(['localhost', '127.0.0.1', '[::1]'])

function hostname(hostHeader = '') {
  return hostHeader.replace(/:\d+$/, '').toLowerCase()
}

function checkLoopback(req) {
  const addr = req.socket?.remoteAddress
  if (!LOOPBACK_ADDR.has(addr) || !LOOPBACK_HOST.has(hostname(req.headers.host))) {
    throw new HttpError(403, 'localhost only')
  }
}

function checkPost(req) {
  checkLoopback(req)
  if (req.headers['x-luna'] !== '1') throw new HttpError(403, 'missing X-Luna header')
  const origin = req.headers.origin
  if (!origin) throw new HttpError(403, 'missing Origin')
  let o
  try {
    o = new URL(origin)
  } catch {
    throw new HttpError(403, 'bad Origin')
  }
  if (o.protocol !== 'http:' || o.host !== req.headers.host) {
    throw new HttpError(403, 'cross-origin request')
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'])
    if (declared > limit) return reject(new HttpError(413, 'body too large'))
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new HttpError(413, 'body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype
}

function validateSite(data) {
  if (!isPlainObject(data)) throw new HttpError(400, 'data must be an object')
  if (typeof data.background !== 'string' || !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(data.background)) {
    throw new HttpError(400, 'background must be a hex color')
  }
  if (!Array.isArray(data.items) || !data.items.every(isPlainObject)) {
    throw new HttpError(400, 'items must be an array of objects')
  }
}

async function atomicWrite(file, contents) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(tmp, contents)
    await rename(tmp, file)
  } catch (err) {
    await unlink(tmp).catch(() => {})
    throw err
  }
}

function imageExt(b) {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return 'gif'
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  return null
}

function etagOf(buf) {
  return '"' + createHash('sha256').update(buf).digest('hex') + '"'
}

function requireIfMatch(req) {
  const tag = req.headers['if-match']
  if (!tag) throw new HttpError(428, 'If-Match header required. Reload the editor and try again.')
  return tag
}

function checkFresh(ifMatch, etag) {
  if (etag === null || ifMatch !== etag) {
    throw new HttpError(
      412,
      'The site was changed elsewhere (another tab or editor) since you loaded it. Reload to get the latest version, then reapply your changes.'
    )
  }
}

export function createEditorMiddleware(config) {
  let publishing = false
  // Changes whenever the server restarts, so an open editor tab can tell it switched versions.
  const bootId = randomBytes(8).toString('hex')
  let lock = Promise.resolve()

  function exclusive(fn) {
    const run = lock.then(fn)
    lock = run.catch(() => {})
    return run
  }

  async function currentEtag() {
    try {
      return etagOf(await readFile(config.dataPath))
    } catch (err) {
      if (err.code === 'ENOENT') return null
      throw err
    }
  }

  async function storeMedia(body, ext) {
    const name = createHash('sha256').update(body).digest('hex').slice(0, 24) + '.' + ext
    await mkdir(config.uploadsPath, { recursive: true })
    await writeFile(path.join(config.uploadsPath, name), body, { flag: 'wx' }).catch((err) => {
      if (err.code !== 'EEXIST') throw err
    })
    return '/uploads/' + name
  }

  async function importMp4(data) {
    const directory = await mkdtemp(path.join(tmpdir(), 'luna-editor-video-'))
    const input = path.join(directory, 'input.mp4')
    const output = path.join(directory, 'output.mp4')
    const source = ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-i', input]
    try {
      await writeFile(input, data)
      let probe
      try {
        probe = await execFileAsync(
          'ffprobe',
          ['-select_streams', 'V:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', ...source],
          { timeout: 15000 }
        )
      } catch (err) {
        if (err.code === 'ENOENT') return { url: await storeMedia(data, 'mp4') }
        throw new HttpError(415, 'Cannot read this MP4. Try exporting it as H.264.')
      }
      const codec = probe.stdout.trim()
      if (!codec) throw new HttpError(415, 'No video track found in this MP4.')
      if (codec !== 'hevc') return { url: await storeMedia(data, 'mp4') }
      try {
        await execFileAsync(
          'ffmpeg',
          [
            '-nostdin',
            ...source,
            '-map',
            '0:V:0',
            '-map',
            '0:a:0?',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '24',
            '-maxrate',
            '2800k',
            '-bufsize',
            '5600k',
            '-pix_fmt',
            'yuv420p',
            '-vf',
            'pad=ceil(iw/2)*2:ceil(ih/2)*2',
            '-threads',
            '4',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-movflags',
            '+faststart',
            '-fs',
            String(MAX_VIDEO + 1),
            output,
          ],
          { timeout: 180000 }
        )
      } catch (err) {
        throw new HttpError(
          422,
          err.code === 'ENOENT'
            ? 'Install FFmpeg to convert HEVC videos.'
            : 'HEVC conversion failed. Try a shorter H.264 MP4.'
        )
      }
      if ((await stat(output)).size > MAX_VIDEO) {
        throw new HttpError(413, 'Converted MP4 exceeds 25 MiB. Trim or compress the clip first.')
      }
      return { url: await storeMedia(await readFile(output), 'mp4'), converted: true }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  async function handle(req, res, next) {
    const url = (req.url || '').split('?')[0]
    if (url !== '/editor' && !url.startsWith('/editor/')) return next()

    checkLoopback(req)
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'")

    if (req.method === 'POST' && publishing) {
      throw new HttpError(409, 'A build or publish is already running.')
    }

    if (url === '/editor/config' && req.method === 'GET') {
      return send(res, 200, {
        siteName: config.siteName,
        domain: config.domain,
        siteId: config.siteId,
        outDir: config.outDir,
        canPublish: config.canPublish,
        confirmToken: config.confirmToken,
        siteHosts: config.siteHosts,
        version: VERSION,
        bootId,
      })
    }

    if (url === '/editor/vendor/quill.js' && req.method === 'GET') {
      const file = await readFile(resolveQuillFile('quill.js')).catch(() => {
        throw new HttpError(404, 'Quill script not found. Run npm install in luna-editor.')
      })
      return send(res, 200, file, 'text/javascript; charset=utf-8')
    }

    if (url === '/editor/vendor/quill.core.css' && req.method === 'GET') {
      const file = await readFile(resolveQuillFile('quill.core.css')).catch(() => {
        throw new HttpError(404, 'Quill stylesheet not found. Run npm install in luna-editor.')
      })
      return send(res, 200, file, 'text/css; charset=utf-8')
    }

    if (req.method === 'GET' && EDITOR_STATIC[url]) {
      const [dir, name, type] = EDITOR_STATIC[url]
      const file = await readFile(path.join(dir, name)).catch((err) => {
        throw err.code === 'ENOENT' ? new HttpError(404, `${name} not found`) : err
      })
      return send(res, 200, file, type)
    }

    if (url === '/editor/data' && req.method === 'GET') {
      let buf
      try {
        buf = await readFile(config.dataPath)
      } catch (err) {
        if (err.code === 'ENOENT') throw new HttpError(404, `${config.dataFile} not found`)
        throw err
      }
      res.setHeader('ETag', etagOf(buf))
      return send(res, 200, buf)
    }

    if (url === '/editor/data' && req.method === 'POST') {
      checkPost(req)
      const ifMatch = requireIfMatch(req)
      let data
      try {
        data = JSON.parse((await readBody(req, MAX_JSON)).toString('utf8'))
      } catch (err) {
        if (err instanceof HttpError) throw err
        throw new HttpError(400, 'invalid JSON')
      }
      validateSite(data)
      if (!Array.isArray(data.pages)) {
        throw new HttpError(409, 'Editor updated. Refresh before saving pages.')
      }
      const slugs = new Set()
      for (const page of data.pages) {
        validateSite(page)
        if (!validSlug(page.slug) || slugs.has(page.slug) || typeof page.title !== 'string') {
          throw new HttpError(400, 'Invalid or duplicate page address')
        }
        slugs.add(page.slug)
      }
      const contents = Buffer.from(JSON.stringify(data, null, 2) + '\n', 'utf8')
      await exclusive(async () => {
        if (publishing) throw new HttpError(409, 'A build or publish is already running.')
        checkFresh(ifMatch, await currentEtag())
        await atomicWrite(config.dataPath, contents)
        if (config.autoBuild) {
          await buildSite(config, data)
        }
      })
      res.setHeader('ETag', etagOf(contents))
      return send(res, 200, { ok: true })
    }

    if (url === '/editor/publish' && req.method === 'POST') {
      checkPost(req)
      const ifMatch = requireIfMatch(req)
      const token = (await readBody(req, 128)).toString('utf8')
      if (token !== config.confirmToken) {
        throw new HttpError(400, 'Confirmation required')
      }
      await exclusive(async () => {
        if (publishing) throw new HttpError(409, 'A build or publish is already running.')
        checkFresh(ifMatch, await currentEtag())
        publishing = true
      })
      try {
        let built = null
        if (config.autoBuild || !config.canPublish) {
          built = await buildSite(config)
        }
        if (config.canPublish) {
          const shell = process.platform === 'win32' ? 'cmd.exe' : 'sh'
          const args = process.platform === 'win32' ? ['/c', config.publishCommand] : ['-c', config.publishCommand]
          await execFileAsync(shell, args, {
            cwd: config.root,
            timeout: 180000,
            env: { ...process.env, CI: 'true' },
          })
          return send(res, 200, {
            ok: true,
            message: `Published ${config.domain || config.siteName}`,
          })
        }
        return send(res, 200, {
          ok: true,
          built: true,
          message: `Built ${built.pageCount} page${built.pageCount === 1 ? '' : 's'} into ${config.outDir}`,
        })
      } catch (err) {
        console.error('[publish]', err)
        throw new HttpError(
          502,
          config.canPublish
            ? 'Publish command failed. Check the terminal output for details.'
            : 'Could not build the static site. Check the terminal output for details.'
        )
      } finally {
        publishing = false
      }
    }

    if (url === '/editor/pdf' && req.method === 'POST') {
      checkPost(req)
      const body = await readBody(req, MAX_PDF)
      if (!body.subarray(0, 1024).includes('%PDF-')) {
        throw new HttpError(415, 'Choose a PDF document.')
      }
      const xml = await new Promise((resolve, reject) => {
        const proc = execFile(
          'pdftohtml',
          ['-xml', '-dataurls', '-stdout', '-zoom', '1', '-', '-'],
          { timeout: 20000, maxBuffer: 60 * 1024 * 1024 },
          (error, stdout) =>
            error
              ? reject(
                  new HttpError(
                    422,
                    error.code === 'ENOENT'
                      ? 'Install Poppler (pdftohtml) to import PDFs.'
                      : 'Could not read this PDF. Try a smaller, unlocked document.'
                  )
                )
              : resolve(stdout)
        )
        proc.stdin.on('error', () => {})
        proc.stdin.end(body)
      })
      const parts = []
      let cursor = 0
      for (const match of xml.matchAll(/<image [^>]*?src="(data:image\/[a-z]+;base64,([^"]+))"/gi)) {
        const bytes = Buffer.from(match[2], 'base64')
        const ext = imageExt(bytes)
        if (!ext || bytes.length > 25 * 1024 * 1024) {
          throw new HttpError(422, 'An embedded image is unsupported or exceeds 25 MiB.')
        }
        const index = match.index + match[0].indexOf(match[1])
        parts.push(xml.slice(cursor, index), await storeMedia(bytes, ext))
        cursor = index + match[1].length
      }
      parts.push(xml.slice(cursor))
      return send(res, 200, { xml: parts.join('') })
    }

    if (url === '/editor/video' && req.method === 'POST') {
      checkPost(req)
      const data = await readBody(req, MAX_VIDEO)
      const ext =
        data.toString('ascii', 4, 8) === 'ftyp'
          ? 'mp4'
          : data.subarray(0, 4).toString('hex') === '1a45dfa3' && data.subarray(0, 256).includes('webm')
          ? 'webm'
          : null
      if (!ext) throw new HttpError(415, 'Use an MP4 or WebM video.')
      return send(res, 200, ext === 'mp4' ? await importMp4(data) : { url: await storeMedia(data, ext) })
    }

    if (url === '/editor/upload' && req.method === 'POST') {
      checkPost(req)
      const body = await readBody(req, MAX_IMAGE)
      const ext = imageExt(body)
      if (!ext) throw new HttpError(415, 'only PNG, JPEG, GIF or WEBP images')
      return send(res, 200, { url: await storeMedia(body, ext) })
    }

    const known =
      EDITOR_STATIC[url] ||
      ['/editor/config', '/editor/data', '/editor/upload', '/editor/video', '/editor/pdf', '/editor/publish'].includes(url)
    throw known ? new HttpError(405, 'method not allowed') : new HttpError(404, 'not found')
  }

  return function middleware(req, res, next) {
    handle(req, res, next).catch((err) => {
      if (res.headersSent) return res.end()
      const status = err instanceof HttpError ? err.status : 500
      if (status === 500) console.error('[editor]', err)
      send(res, status, { error: status === 500 ? 'server error' : err.message })
    })
  }
}

function safeSubpath(baseDir, urlPath) {
  let decoded
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  const stripped = decoded.replace(/^\/+/, '')
  const segments = stripped.split('/').filter(Boolean)
  if (segments.some((seg) => seg === '..' || seg === '.' || seg.startsWith('.'))) return null
  const resolved = path.resolve(baseDir, stripped)
  const rel = path.relative(baseDir, resolved)
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null
  return resolved
}

async function streamFileWithRanges(req, res, filePath) {
  const info = await stat(filePath).catch(() => null)
  if (!info?.isFile()) return false

  const ext = path.extname(filePath).toLowerCase()
  const type = MIME_TYPES[ext] || 'application/octet-stream'
  const size = info.size

  res.setHeader('Content-Type', type)
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Cache-Control', 'no-cache')

  const rangeHeader = req.headers.range
  if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
    const [, startStr, endStr] = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i)
    const start = startStr ? Number(startStr) : Math.max(0, size - Number(endStr))
    const end = startStr && endStr ? Math.min(size - 1, Number(endStr)) : size - 1
    if (start > end || start >= size) {
      res.statusCode = 416
      res.setHeader('Content-Range', `bytes */${size}`)
      res.end()
      return true
    }
    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
    res.setHeader('Content-Length', String(end - start + 1))
    if (req.method === 'HEAD') {
      res.end()
      return true
    }
    createReadStream(filePath, { start, end }).pipe(res)
    return true
  }

  res.statusCode = 200
  res.setHeader('Content-Length', String(size))
  if (req.method === 'HEAD') {
    res.end()
    return true
  }
  createReadStream(filePath).pipe(res)
  return true
}

export function createSiteHandler(config) {
  const forbiddenRootFiles = new Set([
    path.resolve(config.configPath),
    path.resolve(config.dataPath),
  ])

  return async function handleSite(req, res) {
    if (!['GET', 'HEAD'].includes(req.method)) {
      return send(res, 405, { error: 'method not allowed' })
    }

    const rawUrl = (req.url || '/').split('?')[0]

    // Built-in site assets (/assets/site.css, /assets/dropdowns.js)
    if (rawUrl === '/assets/site.css' || rawUrl === '/assets/dropdowns.js') {
      const name = path.basename(rawUrl)
      const file = await readFile(path.join(SRC_DIR, name))
      const type = name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'
      return send(res, 200, req.method === 'HEAD' ? '' : file, type)
    }

    // Uploaded media with HTTP Range support for video seeking
    if (rawUrl.startsWith('/uploads/')) {
      const filePath = safeSubpath(config.uploadsPath, rawUrl.slice('/uploads/'.length))
      if (filePath && (await streamFileWithRanges(req, res, filePath))) return
      return send(res, 404, 'Not found', 'text/plain; charset=utf-8')
    }

    // Live rendered pages from site.json
    const cleanPath = rawUrl === '/' ? '/' : rawUrl.replace(/\/+$/, '')
    try {
      const data = JSON.parse(await readFile(config.dataPath, 'utf8'))
      let page = null
      if (cleanPath === '/') {
        page = data
      } else {
        const slug = cleanPath.slice(1)
        page = (data.pages || []).find((p) => p.slug === slug) || null
      }
      if (page) {
        const html = renderHtmlPage(page, config, { assetPrefix: '/assets' })
        return send(res, 200, req.method === 'HEAD' ? '' : html, 'text/html; charset=utf-8')
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error('[site]', err)
        return send(res, 500, 'Could not render page', 'text/plain; charset=utf-8')
      }
    }

    // Fallback to static files in publicDir or website root (e.g. favicon.ico, custom images)
    for (const baseDir of [config.publicPath, config.root]) {
      const candidate = safeSubpath(baseDir, rawUrl)
      if (!candidate) continue
      if (forbiddenRootFiles.has(candidate)) continue
      if (candidate.split(path.sep).includes('node_modules')) continue
      if (await streamFileWithRanges(req, res, candidate)) return
    }

    return send(
      res,
      404,
      `<!doctype html><meta charset="utf-8"><title>404 · ${config.siteName}</title><body style="font-family:system-ui;padding:48px;background:#141620;color:#eef0f8"><h1>Page not found</h1><p><a href="/" style="color:#97ecd4">← Back home</a> · <a href="/editor" style="color:#97ecd4">Open editor</a></p></body>`,
      'text/html; charset=utf-8'
    )
  }
}

export function createServer(config) {
  const editorMiddleware = createEditorMiddleware(config)
  const siteHandler = createSiteHandler(config)

  return http.createServer((req, res) => {
    editorMiddleware(req, res, () => {
      siteHandler(req, res).catch((err) => {
        if (res.headersSent) return res.end()
        console.error('[server]', err)
        send(res, 500, 'Internal server error', 'text/plain; charset=utf-8')
      })
    })
  })
}

function isPortBusyOn(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => {
      socket.destroy()
      resolve(false)
    })
  })
}

export async function startServer(config, { port = config.port, strictPort = false } = {}) {
  const requested = port === 0 ? 0 : Number(port) || 4397
  let candidate = requested
  const maxAttempts = strictPort || requested === 0 ? 1 : 20

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (candidate > 0 && (await isPortBusyOn('::1', candidate))) {
      if (attempt + 1 < maxAttempts) {
        candidate++
        continue
      }
      const err = new Error(`Port ${candidate} is already in use on localhost (::1).`)
      err.code = 'EADDRINUSE'
      throw err
    }

    const server = createServer(config)
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(candidate, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })
      const actualPort = server.address().port
      return {
        server,
        port: actualPort,
        url: `http://localhost:${actualPort}/`,
        editorUrl: `http://localhost:${actualPort}/editor`,
        // Requests in flight (a save, a publish) finish first; idle keep-alive connections don't hold it open.
        close: () =>
          new Promise((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()))
            server.closeIdleConnections?.()
          }),
      }
    } catch (err) {
      if (err.code === 'EADDRINUSE' && attempt + 1 < maxAttempts) {
        candidate++
        continue
      }
      throw err
    }
  }
  throw new Error('Could not find an available local port.')
}

// Optional Vite / Astro plugin adapter.
export default function lunaEditorPlugin(options = {}) {
  return {
    name: 'luna-editor',
    apply: 'serve',
    async configureServer(server) {
      const targetDir = options.root || server.config?.root || process.cwd()
      const config = await loadConfig(targetDir, options)
      server.middlewares.use(createEditorMiddleware(config))
    },
  }
}
