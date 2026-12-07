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

  // Asked side by side: the 360p file with sound, and the sharper separate files.
  const separate = findSeparate(videoId, signal)
  separate.catch(() => {}) // awaited below; this only keeps an early failure quiet

  let item: RawItem
  let pictureOnly = false
  try {
    item = toItem(videoId, await findMuxed(videoId, signal))
  } catch (error) {
    // Like yt-dlp moving on to its next client: when the Android app gets the
    // bot check or no file with sound, the separate files can still be saved.
    const files = await separate.catch(() => null)
    const recoverable = error instanceof ExtractError && [TEXT.botCheck, TEXT.noFile].includes(error.message)
    if (signal?.aborted || !files || !recoverable) throw error
    item = { ...toItem(videoId, files.video), relayPath: `/youtube?v=${videoId}&itag=${files.video.itag}` }
    pictureOnly = true
  }

  const files = await separate
  if (files) {
    item.audio = { url: files.audio.url, relayPath: `/youtube?v=${videoId}&itag=${files.audio.itag}` }
    if (pictureOnly || area(files.video) > area(item)) {
      item.hd = {
        url: files.video.url,
        relayPath: `/youtube?v=${videoId}&itag=${files.video.itag}`,
        width: toNumber(files.video.width),
        height: toNumber(files.video.height),
      }
    }
  }
  return [item]
}

async function findMuxed(videoId: string, signal?: AbortSignal): Promise<Format & { url: string }> {
  for (let attempt = 1; ; attempt++) {
    const player = await askPlayer(videoId, CLIENT, signal)
    const problem = whyUnplayable(player)
    if (problem) throw new ExtractError(problem)
    // YouTube leaves the combined file out of some answers at random, and an
    // answer about another video is no use (yt-dlp checks this too).
    const file = player.videoDetails?.videoId === videoId ? bestMuxed(player) : null
    if (file) return file
    if (attempt === ATTEMPTS) throw new ExtractError(TEXT.noFile)
  }
}

/** The sharpest H.264 picture and the AAC sound, as separate files (yt-dlp's bestvideo+bestaudio), or null. */
async function findSeparate(videoId: string, signal?: AbortSignal): Promise<{ video: Stream; audio: Stream } | null> {
  try {
    const player = await askPlayer(videoId, HD_CLIENT, signal)
    if (player.playabilityStatus?.status !== 'OK' || player.videoDetails?.videoId !== videoId) return null
    return pickSeparate(player)
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
}

type Stream = Format & { url: string }

/**
 * yt-dlp's rules for usable separate files: a plain address, no DRM, not
 * streamed in live-style segments, and not a damaged copy much shorter than
 * the video. H.264 and AAC, so the merged MP4 plays everywhere.
 */
function pickSeparate(player: PlayerResponse): { video: Stream; audio: Stream } | null {
  const duration = Number(player.videoDetails?.lengthSeconds) * 1000 || 0
  const usable = (player.streamingData?.adaptiveFormats ?? []).filter(
    (format): format is Stream =>
      isStreamUrl(format.url) &&
      !format.drmFamilies &&
      format.type !== 'FORMAT_STREAM_TYPE_OTF' &&
      !format.targetDurationSec &&
      !(duration && Number(format.approxDurationMs) < duration / 2),
  )
  const video = usable
    .filter((format) => /^video\/mp4;.*avc1/.test(format.mimeType ?? ''))
    .sort((a, b) => area(b) - area(a) || (b.bitrate ?? 0) - (a.bitrate ?? 0))[0]
  // The original language's track, not a dubbed one; not the volume-levelled (DRC) copy.
  const original = (format: Stream) =>
    !format.audioTrack || format.audioTrack.audioIsDefault || /original/i.test(format.audioTrack.displayName ?? '')
  const audio = usable
    .filter((format) => /^audio\/mp4;.*mp4a/.test(format.mimeType ?? ''))
    .sort(
      (a, b) =>
        Number(original(b)) - Number(original(a)) ||
        Number(Boolean(a.isDrc)) - Number(Boolean(b.isDrc)) ||
        (b.bitrate ?? 0) - (a.bitrate ?? 0),
    )[0]
  return video && audio ? { video, audio } : null
}

function area(size: { width?: unknown; height?: unknown }): number {
  return (toNumber(size.width) ?? 0) * (toNumber(size.height) ?? 0)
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

// YouTube's Studio app for iPhone. Its separate picture and sound files come
// unscrambled and need no proof-of-origin token, in H.264 and AAC only, but
// it has no file with both (yt-dlp: ios_producer in youtube/_base.py; checked
// December 2026). The relay asks it again for the files' bytes.
const HD_CLIENT = {
  clientName: 'IOS_PRODUCER',
  clientVersion: '0.147.945',
  deviceMake: 'Apple',
  deviceModel: 'iPhone16,2',
  userAgent: 'com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
  osName: 'iPhone',
  osVersion: '18.3.2.22D82',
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
  bitrate?: number
  approxDurationMs?: string
  drmFamilies?: unknown
  type?: string
  targetDurationSec?: number
  isDrc?: boolean
  audioTrack?: { audioIsDefault?: boolean; displayName?: string }
}

type PlayerResponse = {
  playabilityStatus?: { status?: string; reason?: string }
  videoDetails?: { videoId?: string; lengthSeconds?: string; isLive?: boolean; isLiveContent?: boolean; isUpcoming?: boolean }
  streamingData?: { formats?: Format[]; adaptiveFormats?: Format[] }
}

async function askPlayer(videoId: string, client: object, signal?: AbortSignal): Promise<PlayerResponse> {
  const body = JSON.stringify({ videoId, contentCheckOk: true, racyCheckOk: true, context: { client } })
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
