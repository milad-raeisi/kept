import { ExtractError } from '@/lib/relay'
import { MESSAGES, largest, toNumber, type Extractor, type RawItem } from './common'

/**
 * YouTube: the browser asks YouTube's own player API (InnerTube) which files a
 * video has, then downloads the file straight from YouTube's servers.
 *
 * Both steps run in the user's browser on purpose: YouTube's file links only
 * work for the IP address that asked for them, so the relay can't fetch them.
 * YouTube refuses API requests from other sites but accepts "Origin: null",
 * which is what a sandboxed frame sends, so the request is made from one.
 */
export const extractYouTube: Extractor = async (url, signal) => {
  const videoId = youtubeVideoId(url)
  if (!videoId) throw new ExtractError(TEXT.link)

  for (let attempt = 1; ; attempt++) {
    const player = await askPlayer(videoId, signal)
    const problem = whyUnplayable(player)
    if (problem) throw new ExtractError(problem)
    const file = bestMuxed(player)
    if (file) return [toItem(videoId, file)]
    // YouTube leaves the combined file out of some answers at random.
    if (attempt === ATTEMPTS) throw new ExtractError(TEXT.noFile)
  }
}

const TEXT = {
  link: 'Open the video itself and copy its link (it contains watch?v=, youtu.be/ or /shorts/).',
  notFound: "This video doesn't exist, was removed, or isn't public.",
  private: "This video is private. Only people the uploader invited can watch it, so it can't be saved here.",
  age: "This video is age-restricted, and YouTube only plays it for signed-in adults. It can't be saved here.",
  live: 'This is a live stream. Try again after it ends and YouTube has posted the recording.',
  upcoming: "This live stream or premiere hasn't started yet. Try again after it has aired.",
  botCheck: "YouTube wants to make sure you aren't a bot. Wait a few minutes and try again, or try on another network.",
  members: "This video is only for the channel's paying members, so it can't be saved here.",
  region: "YouTube doesn't show this video in your country, so it can't be saved here.",
  paid: "This video has to be bought or rented on YouTube, so it can't be saved here.",
  signIn: "YouTube wants a sign-in to play this video, so it can't be saved here. If it plays in a private browser window, wait a minute and try again.",
  blocked: "YouTube won't play this video outside its own apps, so it can't be saved here.",
  noFile: "YouTube didn't offer a file with both picture and sound this time. Try again in a minute.",
  unreachable: 'Could not reach YouTube. Check your connection and try again.',
  refused: 'YouTube refused the request. Wait a minute and try again.',
}

const ATTEMPTS = 4
const TIMEOUT_MS = 20_000
const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false'

// The Android app. Its file links work without a proof-of-origin token, unlike
// the web player's, and aren't scrambled (checked December 2026).
const CLIENT = {
  clientName: 'ANDROID',
  clientVersion: '20.10.38',
  osName: 'Android',
  osVersion: '11',
  userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip',
  // whyUnplayable() reads YouTube's English reasons.
  hl: 'en',
}

const VIDEO_ID = /^[\w-]{11}$/

/** The 11-character video id in any of YouTube's link forms, or null. */
export function youtubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  const [, first = '', second] = url.pathname.split('/')
  let candidate: string | null | undefined
  if (host === 'youtu.be' || host.endsWith('.youtu.be')) candidate = first
  else if (/^(?:shorts|live|embed|v|e)$/.test(first)) candidate = second
  else candidate = url.searchParams.get('v')
  return candidate && VIDEO_ID.test(candidate) ? candidate : null
}

type Format = {
  itag?: number
  url?: string
  mimeType?: string
  width?: number
  height?: number
}

type PlayerResponse = {
  playabilityStatus?: { status?: string; reason?: string }
  videoDetails?: { isLive?: boolean; isLiveContent?: boolean; isUpcoming?: boolean }
  streamingData?: { formats?: Format[] }
}

async function askPlayer(videoId: string, signal?: AbortSignal): Promise<PlayerResponse> {
  const body = JSON.stringify({ videoId, contentCheckOk: true, racyCheckOk: true, context: { client: CLIENT } })
  const reply = await postFromSandbox(body, signal)
  if (reply.status === 0) throw new ExtractError(TEXT.unreachable)
  if (reply.status === 429) throw new ExtractError(MESSAGES.rateLimited)
  if (reply.status !== 200) throw new ExtractError(TEXT.refused)
  try {
    return JSON.parse(reply.text) as PlayerResponse
  } catch {
    throw new ExtractError(TEXT.refused)
  }
}

/** A plain-text answer for a video YouTube won't play, or null if it will. */
function whyUnplayable(player: PlayerResponse): string | null {
  const { status = 'ERROR', reason = '' } = player.playabilityStatus ?? {}
  const details = player.videoDetails ?? {}
  if (details.isLive) return TEXT.live
  if (details.isUpcoming || status === 'LIVE_STREAM_OFFLINE') return TEXT.upcoming
  if (status === 'OK') return null
  // A stream that is on air right now: "This live stream recording is not available."
  if (details.isLiveContent && /live stream/i.test(reason)) return TEXT.live
  if (/not a bot/i.test(reason)) return TEXT.botCheck
  if (/private/i.test(reason)) return TEXT.private
  // Before the checks below: removal notices say things like "… in your country".
  if (status === 'ERROR') return TEXT.notFound
  if (/\bage\b|inappropriate/i.test(reason)) return TEXT.age
  if (/members/i.test(reason)) return TEXT.members
  if (/country/i.test(reason)) return TEXT.region
  if (/payment|purchase|rent/i.test(reason)) return TEXT.paid
  return status === 'LOGIN_REQUIRED' ? TEXT.signIn : TEXT.blocked
}

/**
 * The largest file with both picture and sound. YouTube now makes only one
 * such file per video, at 360p (itag 18); higher qualities come as separate
 * picture and sound files ("adaptiveFormats"), which would need muxing.
 */
function bestMuxed(player: PlayerResponse): (Format & { url: string }) | null {
  const files = (player.streamingData?.formats ?? []).filter(
    (format): format is Format & { url: string } =>
      isStreamUrl(format.url) && Boolean(format.mimeType?.startsWith('video/')),
  )
  return largest(files)
}

function isStreamUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https:\/\/[\w-]+\.googlevideo\.com\/videoplayback\?/.test(value)
}

function toItem(videoId: string, file: Format & { url: string }): RawItem {
  return {
    type: 'video',
    // Not part of the signature; makes YouTube send the file as a download with this name.
    url: `${file.url}&title=${encodeURIComponent(`youtube-${videoId}-1`)}`,
    // The /vi/*.jpg thumbnails always exist and allow other sites to read them.
    preview: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    width: toNumber(file.width),
    height: toNumber(file.height),
    ext: extFromMime(file.mimeType),
    // The link works only from this browser's IP, and YouTube doesn't let
    // other sites read it, so saving and sharing go through the relay, which
    // asks YouTube for the same 360p file (itag 18) itself.
    relayPath: `/youtube?v=${videoId}`,
  }
}

function extFromMime(mimeType: string | undefined): string {
  const subtype = mimeType?.match(/^video\/([\w-]+)/)?.[1]
  if (subtype === '3gpp') return '3gp'
  return subtype ?? 'mp4'
}

type FrameReply = { status: number; text: string }

// Runs inside the sandboxed frame. The body is sent as a string, so the
// request stays "simple": no preflight, which YouTube would refuse.
const FRAME_SCRIPT = `onmessage = async (event) => {
  const port = event.ports[0]
  if (!port) return
  try {
    const response = await fetch(${JSON.stringify(PLAYER_URL)}, { method: 'POST', body: String(event.data), credentials: 'omit' })
    port.postMessage({ status: response.status, text: await response.text() })
  } catch (error) {
    port.postMessage({ status: 0, text: String(error) })
  }
}`

/** POSTs to InnerTube from a sandboxed frame, whose requests carry "Origin: null". */
function postFromSandbox(body: string, signal?: AbortSignal): Promise<FrameReply> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    const channel = new MessageChannel()
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      channel.port1.close()
      frame.remove()
      settle()
    }
    const onAbort = () => finish(() => reject(signal?.reason))

    timer = setTimeout(() => finish(() => reject(new ExtractError(TEXT.unreachable))), TIMEOUT_MS)
    signal?.addEventListener('abort', onAbort, { once: true })
    channel.port1.onmessage = (event: MessageEvent<FrameReply>) => finish(() => resolve(event.data))

    // Scripts only, no allow-same-origin: that is what makes the origin "null".
    frame.setAttribute('sandbox', 'allow-scripts')
    frame.hidden = true
    frame.srcdoc = `<script>${FRAME_SCRIPT}</script>`
    frame.addEventListener('load', () => frame.contentWindow?.postMessage(body, '*', [channel.port2]), { once: true })
    document.body.append(frame)
  })
}
