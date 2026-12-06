/**
 * video-dl relay: a tiny Cloudflare Worker.
 *
 * Most platforms don't let a web page on another site read their pages or
 * files (no CORS headers), so the app asks this worker to fetch them. All the
 * parsing happens in the browser; the worker only relays.
 *
 *   GET /page?url=…              a post page on one of PAGE_HOSTS
 *   GET /media?url=…&filename=…  a photo/video file from one of MEDIA_HOSTS
 *   GET /youtube?v=…&filename=…  a YouTube video's file (see relayYouTube)
 *
 * It is not an open proxy: only the hosts below are allowed, and /page only
 * answers the app's own origins (ALLOWED_ORIGINS in wrangler.toml).
 */

type Env = { ALLOWED_ORIGINS: string }

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
}

/** Pages the app may read. */
const PAGE_HOSTS = [
  'instagram.com',
  'linkedin.com',
  'cdn.syndication.twimg.com',
  'facebook.com',
  'fb.watch',
  'threads.com',
  'pinterest.com', // www., api. (pin.it redirects through it)
  'pin.it',
  'reddit.com', // www. and embed.
]
/** CDNs the app may download files from. */
const MEDIA_HOSTS = [
  'cdninstagram.com',
  'fbcdn.net',
  'licdn.com',
  'twimg.com',
  'googlevideo.com',
  'pinimg.com',
  'redd.it', // i., v., packaged-media., preview.
  'bsky.app', // cdn., when an account's own server can't be found
  'bsky.network', // the servers Bluesky hosts accounts on
]

const PASS_THROUGH = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']

function hostAllowed(url: URL, domains: string[]) {
  const host = url.hostname.toLowerCase()
  return url.protocol === 'https:' && domains.some((d) => host === d || host.endsWith(`.${d}`))
}

function parseTarget(value: string | null): URL | null {
  if (!value) return null
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function corsHeaders(origin: string | null, env: Env): Record<string, string> {
  const allowed = env.ALLOWED_ORIGINS.split(',').map((o) => o.trim())
  if (!origin || !allowed.includes(origin)) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range',
    'Access-Control-Expose-Headers': 'X-Final-Url, Content-Length, Content-Range',
    Vary: 'Origin',
  }
}

function reply(status: number, message: string, headers: Record<string, string> = {}) {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  })
}

async function relayPage(target: URL, cors: Record<string, string>) {
  const upstream = await fetch(target.href, {
    headers: {
      ...BROWSER_HEADERS,
      Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Dest': 'document',
    },
    redirect: 'follow',
  })
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') ?? 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      // Lets the app spot a redirect to a login page.
      'X-Final-Url': upstream.url,
      ...cors,
    },
  })
}

async function relayMedia(request: Request, target: URL, filename: string | null, cors: Record<string, string>) {
  const headers: Record<string, string> = { ...BROWSER_HEADERS, 'Accept-Encoding': 'identity' }
  const range = request.headers.get('Range')
  if (range) headers.Range = range

  const upstream = await fetch(target.href, { headers, redirect: 'follow' })
  if (!hostAllowed(new URL(upstream.url), MEDIA_HOSTS)) return reply(502, 'Unexpected redirect.', cors)
  if (!upstream.ok) return reply(upstream.status, `The platform answered ${upstream.status}.`, cors)

  const out: Record<string, string> = {
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    ...cors,
  }
  for (const name of PASS_THROUGH) {
    const value = upstream.headers.get(name)
    if (value) out[name] = value
  }
  if (filename) {
    out['Content-Disposition'] = `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`
  }
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: out })
}

/** YouTube's Android app. Its file links need no proof-of-origin token. */
const YOUTUBE_CLIENT = {
  clientName: 'ANDROID',
  clientVersion: '20.10.38',
  osName: 'Android',
  osVersion: '11',
  userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip',
  hl: 'en',
}

type YouTubePlayer = {
  playabilityStatus?: { status?: string; reason?: string }
  streamingData?: { formats?: { itag?: number; url?: string }[] }
}

/**
 * A YouTube video's one file with sound (360p, itag 18). YouTube's file links
 * only work for the IP that asked for them, so the worker asks and downloads
 * in the same request.
 */
async function relayYouTube(request: Request, videoId: string, filename: string | null, cors: Record<string, string>) {
  // YouTube leaves this file out of some answers at random.
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': YOUTUBE_CLIENT.userAgent,
        'X-YouTube-Client-Name': '3',
        'X-YouTube-Client-Version': YOUTUBE_CLIENT.clientVersion,
      },
      body: JSON.stringify({ videoId, contentCheckOk: true, racyCheckOk: true, context: { client: YOUTUBE_CLIENT } }),
    })
    if (!answer.ok) return reply(answer.status === 429 ? 429 : 502, `YouTube answered ${answer.status}.`, cors)
    const player = (await answer.json().catch(() => null)) as YouTubePlayer | null
    const playability = player?.playabilityStatus
    if (playability?.status !== 'OK') return reply(403, playability?.reason ?? 'YouTube will not play this video.', cors)
    const file = player?.streamingData?.formats?.find((format) => format.itag === 18 && format.url)
    if (file?.url) return relayMedia(request, new URL(file.url), filename, cors)
  }
  return reply(502, 'YouTube did not offer a file with sound.', cors)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    const cors = corsHeaders(origin, env)

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    if (request.method !== 'GET' && request.method !== 'HEAD') return reply(405, 'Method not allowed.', cors)

    // Browsers send Origin on cross-site fetches; refuse other sites' pages.
    if (origin && !cors['Access-Control-Allow-Origin']) return reply(403, 'Origin not allowed.')

    const target = parseTarget(url.searchParams.get('url'))
    try {
      if (url.pathname === '/page') {
        if (!cors['Access-Control-Allow-Origin']) return reply(403, 'Origin not allowed.')
        if (!target || !hostAllowed(target, PAGE_HOSTS)) return reply(400, 'That host is not allowed.', cors)
        return await relayPage(target, cors)
      }
      if (url.pathname === '/youtube') {
        if (!cors['Access-Control-Allow-Origin']) return reply(403, 'Origin not allowed.')
        const videoId = url.searchParams.get('v') ?? ''
        if (!/^[\w-]{11}$/.test(videoId)) return reply(400, 'Not a YouTube video id.', cors)
        return await relayYouTube(request, videoId, url.searchParams.get('filename'), cors)
      }
      if (url.pathname === '/media') {
        if (!target || !hostAllowed(target, MEDIA_HOSTS)) return reply(400, 'That host is not allowed.', cors)
        return await relayMedia(request, target, url.searchParams.get('filename'), cors)
      }
    } catch {
      return reply(502, 'Could not reach the platform.', cors)
    }
    return reply(200, 'video-dl relay', cors)
  },
}
