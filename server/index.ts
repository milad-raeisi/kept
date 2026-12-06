/**
 * The API behind the app.
 *
 *   POST /api/extract  { url }  → the photos and videos in that post
 *   GET  /api/media/:id[?dl=1]  → streams one file from the platform's CDN
 *
 * Extraction runs server/extract.py (yt-dlp + gallery-dl). Files are never
 * stored here: each one is streamed from its CDN as the browser asks for it.
 * With --serve-app (npm start) the built app in dist/ is served too.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'

const ROOT = path.resolve(import.meta.dirname, '..')
const PORT = Number(process.env.PORT ?? 8787)
const HOST = process.env.HOST ?? '127.0.0.1'
const PYTHON = process.env.PYTHON ?? path.join(ROOT, '.venv', 'bin', 'python')
const EXTRACTOR = path.join(ROOT, 'server', 'extract.py')
const DIST = path.join(ROOT, 'dist')
const SERVE_APP = process.argv.includes('--serve-app')

const EXTRACT_TIMEOUT_MS = 120_000
const MEDIA_TTL_MS = 60 * 60_000 // CDN links expire anyway; keep ours an hour
const MAX_BODY_BYTES = 16 * 1024
const MAX_EXTRACTOR_OUTPUT = 8 * 1024 * 1024

type Platform = 'instagram' | 'twitter' | 'linkedin'

/** One file as server/extract.py reports it. */
type ExtractedItem = {
  type: 'image' | 'video'
  url: string
  ext: string
  width: number | null
  height: number | null
  thumbnail: string | null
  headers: Record<string, string>
}

type ExtractorOutput =
  | { ok: true; platform: Platform; title: string | null; items: ExtractedItem[] }
  | { ok: false; error: string }

/** A CDN file the browser may fetch through /api/media/:id. */
type StoredMedia = {
  url: string
  headers: Record<string, string>
  filename: string
  expires: number
}

const media = new Map<string, StoredMedia>()

setInterval(() => {
  const now = Date.now()
  for (const [id, item] of media) if (item.expires < now) media.delete(id)
}, 5 * 60_000).unref()

function remember(url: string, headers: Record<string, string>, filename: string) {
  const id = randomUUID()
  media.set(id, { url, headers, filename, expires: Date.now() + MEDIA_TTL_MS })
  return id
}

// --- helpers ------------------------------------------------------------

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function platformOf(url: URL): Platform | null {
  const host = url.hostname.toLowerCase()
  const on = (domain: string) => host === domain || host.endsWith(`.${domain}`)
  if (on('instagram.com')) return 'instagram'
  if (on('x.com') || on('twitter.com')) return 'twitter'
  if (on('linkedin.com')) return 'linkedin'
  return null
}

/** A short, filename-safe id for the post, e.g. the tweet id or IG shortcode. */
function postSlug(url: URL): string {
  const patterns = [
    /\/status(?:es)?\/(\d+)/, // x.com/user/status/123
    /\/(?:p|reels?|tv)\/([\w-]+)/, // instagram.com/p/ABC
    /(?:activity|ugcPost|share)[-:](\d+)/, // linkedin activity-123 / urn:li:activity:123
  ]
  const target = safeDecode(url.pathname)
  for (const pattern of patterns) {
    const match = target.match(pattern)
    if (match) return match[1]
  }
  return 'post'
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request is too large.')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'Request body must be JSON.')
  }
}

function runExtractor(url: string, signal: AbortSignal): Promise<ExtractorOutput> {
  return new Promise((resolve, reject) => {
    if (!existsSync(PYTHON)) {
      reject(new HttpError(500, 'Python tools are missing. Run `npm run setup` first.'))
      return
    }
    // No shell: the URL is passed as a single argument.
    const child = spawn(PYTHON, [EXTRACTOR, url], {
      signal,
      timeout: EXTRACT_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > MAX_EXTRACTOR_OUTPUT) child.kill()
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000)
    })
    child.on('error', (error) => {
      if (error.name === 'AbortError') reject(new HttpError(499, 'Request cancelled.'))
      else reject(error)
    })
    child.on('close', (code, killedBy) => {
      if (killedBy === 'SIGTERM' && !stdout.trim()) {
        reject(new HttpError(504, 'The platform took too long to answer. Try again.'))
        return
      }
      try {
        const output = JSON.parse(stdout) as ExtractorOutput
        if (!output.ok && stderr.trim()) console.warn(`extract failed:\n${stderr.trim()}`)
        resolve(output)
      } catch {
        console.error(`extract.py exited with ${code}:\n${stderr}`)
        reject(new HttpError(500, 'The extractor crashed. See the server log.'))
      }
    })
  })
}

// --- routes -------------------------------------------------------------

async function handleExtract(req: IncomingMessage, res: ServerResponse) {
  const body = await readJsonBody(req)
  const raw = typeof body === 'object' && body && 'url' in body ? body.url : null
  if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(400, 'Paste a link first.')

  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new HttpError(400, 'That is not a valid link.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new HttpError(400, 'That is not a valid link.')
  }
  const platform = platformOf(url)
  if (!platform) {
    throw new HttpError(400, 'Only Instagram, X (Twitter) and LinkedIn links are supported.')
  }

  const aborter = new AbortController()
  res.on('close', () => aborter.abort())
  const result = await runExtractor(url.href, aborter.signal)
  if (!result.ok) throw new HttpError(422, result.error)

  const slug = postSlug(url)
  const items = result.items.map((item, index) => {
    const filename = `${platform}-${slug}-${index + 1}.${item.ext}`.replace(/[^\w.-]/g, '_')
    const id = remember(item.url, item.headers, filename)
    let previewId: string | null = null
    if (item.thumbnail === item.url) previewId = id
    else if (item.thumbnail) previewId = remember(item.thumbnail, item.headers, `preview-${filename}`)
    return {
      id,
      type: item.type,
      ext: item.ext,
      width: item.width,
      height: item.height,
      filename,
      src: `/api/media/${id}`,
      preview: previewId && `/api/media/${previewId}`,
    }
  })

  sendJson(res, 200, { platform, items })
}

const PASS_THROUGH_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'last-modified',
  'etag',
]

async function handleMedia(req: IncomingMessage, res: ServerResponse, id: string, download: boolean) {
  const item = media.get(id)
  if (!item || item.expires < Date.now()) {
    throw new HttpError(404, 'This link has expired. Fetch the post again.')
  }

  const aborter = new AbortController()
  res.on('close', () => aborter.abort())

  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
    ...item.headers,
    // Ask for the bytes as stored, so Content-Length stays truthful.
    'Accept-Encoding': 'identity',
  }
  if (req.headers.range) headers.Range = req.headers.range

  const upstream = await fetch(item.url, { headers, signal: aborter.signal, redirect: 'follow' })
  if (!upstream.ok || !upstream.body) {
    throw new HttpError(502, `The platform refused the file (HTTP ${upstream.status}).`)
  }

  const out: Record<string, string> = {
    'Cache-Control': 'private, max-age=3600',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${item.filename}"`,
    'X-Content-Type-Options': 'nosniff',
  }
  for (const name of PASS_THROUGH_HEADERS) {
    const value = upstream.headers.get(name)
    if (value) out[name] = value
  }
  res.writeHead(upstream.status, out)
  if (req.method === 'HEAD') {
    res.end()
    aborter.abort()
    return
  }
  Readable.fromWeb(upstream.body as WebReadableStream<Uint8Array>)
    .on('error', () => res.destroy())
    .pipe(res)
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
}

function serveApp(pathname: string, res: ServerResponse) {
  const requested = path.normalize(path.join(DIST, safeDecode(pathname)))
  const insideDist = requested.startsWith(DIST + path.sep)
  const file =
    insideDist && existsSync(requested) && statSync(requested).isFile()
      ? requested
      : path.join(DIST, 'index.html')
  if (!existsSync(file)) throw new HttpError(404, 'Run `npm run build` first.')

  const cache = file.includes(`${path.sep}assets${path.sep}`)
    ? 'public, max-age=31536000, immutable'
    : 'no-cache'
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[path.extname(file)] ?? 'application/octet-stream',
    'Cache-Control': cache,
  })
  createReadStream(file).pipe(res)
}

// --- server ---------------------------------------------------------------

const server = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost')
  try {
    if (pathname === '/api/extract' && req.method === 'POST') {
      await handleExtract(req, res)
      return
    }
    const mediaMatch = pathname.match(/^\/api\/media\/([\w-]+)$/)
    if (mediaMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      await handleMedia(req, res, mediaMatch[1], searchParams.has('dl'))
      return
    }
    if (pathname.startsWith('/api/')) throw new HttpError(404, 'Not found.')
    if (SERVE_APP && (req.method === 'GET' || req.method === 'HEAD')) {
      serveApp(pathname, res)
      return
    }
    throw new HttpError(404, 'Not found.')
  } catch (error) {
    if (res.headersSent) {
      res.destroy()
      return
    }
    if (error instanceof HttpError) {
      sendJson(res, error.status, { error: error.message })
      return
    }
    if (error instanceof Error && error.name === 'AbortError') return
    console.error(error)
    sendJson(res, 500, { error: 'Something went wrong. See the server log.' })
  }
})

server.listen(PORT, HOST, () => {
  const where = `http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`
  console.log(`API ready on ${where}${SERVE_APP ? ' (serving the built app)' : ''}`)
})
