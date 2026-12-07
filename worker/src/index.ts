/**
 * Kept relay: a tiny Cloudflare Worker.
 *
 * Most platforms don't let a web page on another site read their pages or
 * files (no CORS headers), so the app asks this worker to fetch them. All the
 * parsing happens in the browser; the worker only relays.
 *
 *   GET /page?url=…              a post page on one of PAGE_HOSTS
 *   GET /media?url=…&filename=…  a photo/video file from one of MEDIA_HOSTS
 *   GET /youtube?v=…&itag=…      a YouTube video's file (see relayYouTube)
 *   GET /tiktok?id=…&key=…       a TikTok video's file; &audio=1 for its sound (see relayTikTok)
 *   GET /pinterest?id=…          a pin, from Pinterest's resource API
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
  'tiktok.com', // www., m., vm. and vt. (short links redirect to www.)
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
  'tiktokcdn.com', // photos and covers (p16-…, p19-…)
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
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

const PAGE_HEADERS = {
  ...BROWSER_HEADERS,
  Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Dest': 'document',
}

async function relayPage(target: URL, cors: Record<string, string>) {
  const upstream = await fetch(target.href, { headers: PAGE_HEADERS, redirect: 'follow' })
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

async function relayMedia(
  request: Request,
  target: URL,
  filename: string | null,
  cors: Record<string, string>,
  upstreamHeaders: Record<string, string> = {},
  hosts = MEDIA_HOSTS,
) {
  const headers: Record<string, string> = { ...BROWSER_HEADERS, 'Accept-Encoding': 'identity', ...upstreamHeaders }
  const range = request.headers.get('Range')
  if (range) headers.Range = range

  const upstream = await fetch(target.href, { headers, redirect: 'follow' })
  if (!hostAllowed(new URL(upstream.url), hosts)) return reply(502, 'Unexpected redirect.', cors)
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

/**
 * YouTube's apps, as the player API knows them (yt-dlp: youtube/_base.py).
 * - android: its one file with sound (360p, itag 18) needs no proof-of-origin token.
 * - iosProducer: the iPhone Studio app. Its separate picture and sound files
 *   (H.264 and AAC) come unscrambled and need no token either.
 */
const YOUTUBE_CLIENTS = {
  android: {
    id: '3',
    context: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      osName: 'Android',
      osVersion: '11',
      userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip',
      hl: 'en',
    },
  },
  iosProducer: {
    id: '92',
    context: {
      clientName: 'IOS_PRODUCER',
      clientVersion: '0.147.945',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      userAgent: 'com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      hl: 'en',
    },
  },
}

type YouTubeFormat = { itag?: number; url?: string; mimeType?: string; contentLength?: string }

type YouTubePlayer = {
  playabilityStatus?: { status?: string; reason?: string }
  streamingData?: { formats?: YouTubeFormat[]; adaptiveFormats?: YouTubeFormat[] }
}

/**
 * One file of a YouTube video: by default the one with sound (360p, itag
 * 18), or with `itag`, one of its separate picture or sound files. YouTube's
 * file links only work for the IP that asked for them, so the worker asks and
 * downloads in the same request.
 */
async function relayYouTube(
  request: Request,
  videoId: string,
  itag: number | null,
  filename: string | null,
  cors: Record<string, string>,
  context: Context,
) {
  const separate = itag !== null && itag !== 18
  const client = separate ? YOUTUBE_CLIENTS.iosProducer : YOUTUBE_CLIENTS.android
  // YouTube leaves a file out of some answers at random.
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': client.context.userAgent,
        'X-YouTube-Client-Name': client.id,
        'X-YouTube-Client-Version': client.context.clientVersion,
      },
      body: JSON.stringify({ videoId, contentCheckOk: true, racyCheckOk: true, context: { client: client.context } }),
    })
    if (!answer.ok) return reply(answer.status === 429 ? 429 : 502, `YouTube answered ${answer.status}.`, cors)
    const player = (await answer.json().catch(() => null)) as YouTubePlayer | null
    const playability = player?.playabilityStatus
    if (playability?.status !== 'OK') return reply(403, playability?.reason ?? 'YouTube will not play this video.', cors)
    const list = separate ? player?.streamingData?.adaptiveFormats : player?.streamingData?.formats
    const file = list?.find((format) => format.itag === (itag ?? 18) && format.url)
    if (!file?.url) continue
    const headers = { 'User-Agent': client.context.userAgent }
    if (!separate) return relayMedia(request, new URL(file.url), filename, cors, headers)
    return relayInChunks(request, file, filename, cors, headers, context)
  }
  return reply(502, 'YouTube did not offer this file.', cors)
}

/**
 * yt-dlp's http_chunk_size: YouTube slows a whole-file download of a separate
 * picture or sound file to playback speed, but serves 10 MiB ranges at full
 * speed. The ranges are fetched one after another into one response.
 */
const CHUNK = 10 << 20

/**
 * Cloudflare's free plan allows 50 requests per incoming request, so a file
 * over about 450 MB is fetched in larger ranges rather than stopping partway.
 */
const MAX_CHUNKS = 45

async function relayInChunks(
  request: Request,
  file: YouTubeFormat,
  filename: string | null,
  cors: Record<string, string>,
  headers: Record<string, string>,
  context: Context,
) {
  const target = new URL(file.url ?? '')
  const total = Number(file.contentLength)
  // A player seeking asks for a range already; without a size, chunks can't be planned.
  if (!hostAllowed(target, MEDIA_HOSTS)) return reply(502, 'Unexpected file address.', cors)
  if (!Number.isSafeInteger(total) || total <= 0 || request.headers.get('Range')) {
    return relayMedia(request, target, filename, cors, headers)
  }

  const out: Record<string, string> = {
    'Content-Type': file.mimeType?.split(';')[0] || 'application/octet-stream',
    'Content-Length': String(total),
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    ...cors,
  }
  if (filename) out['Content-Disposition'] = `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`
  if (request.method === 'HEAD') return new Response(null, { headers: out })

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const size = Math.max(CHUNK, Math.ceil(total / MAX_CHUNKS))
  const pump = async () => {
    for (let start = 0; start < total; start += size) {
      const end = Math.min(start + size, total) - 1
      const part = await fetch(target.href, {
        headers: { ...BROWSER_HEADERS, 'Accept-Encoding': 'identity', ...headers, Range: `bytes=${start}-${end}` },
      })
      if (part.status !== 206 || !part.body || !hostAllowed(new URL(part.url), MEDIA_HOSTS)) {
        throw new Error(`YouTube answered ${part.status} for bytes ${start}-${end}.`)
      }
      await part.body.pipeTo(writable, { preventClose: true })
    }
    await writable.close()
  }
  context.waitUntil(pump().catch((error) => writable.abort(error)))
  return new Response(readable, { headers: out })
}

/** What the runtime passes to fetch() besides the request: lets work go on after the response starts. */
type Context = { waitUntil(promise: Promise<unknown>): void }

/** Where TikTok's post page may send the /tiktok route for the file. */
const TIKTOK_FILE_HOSTS = ['tiktok.com', 'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com']

type TikTokFile = { UrlKey?: string; UrlList?: string[] }
type TikTokAudio = { Bitrate?: number; UrlList?: { MainUrl?: string; BackupUrl?: string } }
type TikTokVideo = { PlayAddrStruct?: TikTokFile; bitrateInfo?: { PlayAddr?: TikTokFile }[]; bitrateAudioInfo?: TikTokAudio[] }

/** A file link that works: www.tiktok.com/aweme/… redirects to one that refuses (yt-dlp issue 11034). */
function usableTikTokUrl(links: (string | undefined)[] | undefined): string | undefined {
  return links?.find((link) => link && parseTarget(link)?.hostname !== 'www.tiktok.com')
}

/** The richest of a video's sound-only files. */
function tikTokAudio(video: TikTokVideo | undefined): string | undefined {
  const tracks = [...(video?.bitrateAudioInfo ?? [])].sort((a, b) => (b.Bitrate ?? 0) - (a.Bitrate ?? 0))
  for (const track of tracks) {
    const link = usableTikTokUrl([track.UrlList?.MainUrl, track.UrlList?.BackupUrl])
    if (link) return link
  }
  return undefined
}

/**
 * A TikTok video. Its file links only work with the tt_chain_token cookie
 * that their own page set (any other token gets 403) and a TikTok Referer,
 * so the worker reads the page and downloads the file in the same request.
 * `key` is the UrlKey of the file the app picked; without it, TikTok's default.
 * With `audio`, the video's sound-only file instead.
 */
async function relayTikTok(
  request: Request,
  id: string,
  key: string | null,
  audio: boolean,
  filename: string | null,
  cors: Record<string, string>,
) {
  const page = await fetch(`https://www.tiktok.com/@/video/${id}`, { headers: PAGE_HEADERS, redirect: 'follow' })
  if (!page.ok) return reply(page.status === 429 ? 429 : 502, `TikTok answered ${page.status}.`, cors)
  const token = page.headers
    .getSetCookie()
    .map((cookie) => cookie.match(/^tt_chain_token=([^;]+)/)?.[1])
    .find(Boolean)
  const json = (await page.text()).match(/<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/)?.[1]
  let video: TikTokVideo | undefined
  try {
    video = json ? JSON.parse(json).__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct?.video : undefined
  } catch {
    // handled below
  }
  const picked = video?.bitrateInfo?.find((variant) => key && variant.PlayAddr?.UrlKey === key)?.PlayAddr
  const fileUrl = audio ? tikTokAudio(video) : usableTikTokUrl((picked ?? video?.PlayAddrStruct)?.UrlList)
  if (!token || !fileUrl) return reply(502, 'TikTok did not offer this video.', cors)
  const headers = { Cookie: `tt_chain_token=${token}`, Referer: 'https://www.tiktok.com/' }
  return relayMedia(request, new URL(fileUrl), filename, cors, headers, TIKTOK_FILE_HOSTS)
}

/**
 * A pin from Pinterest's resource API (what yt-dlp reads): it finds pins the
 * widgets API misses, and gives a photo's original with its size. It only
 * answers with this header, and doesn't let other sites read it.
 */
async function relayPinterest(id: string, cors: Record<string, string>) {
  const data = JSON.stringify({ options: { field_set_key: 'unauth_react_main_pin', id } })
  const upstream = await fetch(
    `https://www.pinterest.com/resource/PinResource/get/?data=${encodeURIComponent(data)}`,
    { headers: { ...BROWSER_HEADERS, Accept: 'application/json', 'X-Pinterest-PWS-Handler': 'www/[username].js' } },
  )
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
  })
}

export default {
  async fetch(request: Request, env: Env, context: Context): Promise<Response> {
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
        const itag = url.searchParams.get('itag')
        if (!/^[\w-]{11}$/.test(videoId)) return reply(400, 'Not a YouTube video id.', cors)
        if (itag !== null && !/^\d{1,4}$/.test(itag)) return reply(400, 'Not a YouTube format.', cors)
        return await relayYouTube(request, videoId, itag === null ? null : Number(itag), url.searchParams.get('filename'), cors, context)
      }
      if (url.pathname === '/pinterest') {
        if (!cors['Access-Control-Allow-Origin']) return reply(403, 'Origin not allowed.')
        const id = url.searchParams.get('id') ?? ''
        if (!/^\d{5,25}$/.test(id)) return reply(400, 'Not a pin id.', cors)
        return await relayPinterest(id, cors)
      }
      // No Origin check, like /media: a <video> element sends none.
      if (url.pathname === '/tiktok') {
        const id = url.searchParams.get('id') ?? ''
        const key = url.searchParams.get('key')
        if (!/^\d{5,25}$/.test(id) || (key !== null && !/^\w{1,200}$/.test(key))) {
          return reply(400, 'Not a TikTok video.', cors)
        }
        const audio = url.searchParams.get('audio') === '1'
        return await relayTikTok(request, id, key, audio, url.searchParams.get('filename'), cors)
      }
      if (url.pathname === '/media') {
        if (!target || !hostAllowed(target, MEDIA_HOSTS)) return reply(400, 'That host is not allowed.', cors)
        return await relayMedia(request, target, url.searchParams.get('filename'), cors)
      }
    } catch {
      return reply(502, 'Could not reach the platform.', cors)
    }
    return reply(200, 'Kept relay', cors)
  },
}
