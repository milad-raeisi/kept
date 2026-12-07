import { ExtractError, fetchPage } from '@/lib/relay'
import { MESSAGES, decodeEntities, imageExt, readDashManifest, toNumber, type Extractor, type RawItem, type Rendition } from './common'

/**
 * Reddit refuses logged-out reads of its .json API and puts a script challenge
 * in front of its pages, but the embed pages it serves to other sites
 * (embed.reddit.com) answer normally. They are read through the relay.
 * v.redd.it allows any site; i.redd.it and packaged-media.redd.it only allow
 * Reddit and localhost, so a deployed app downloads those through the relay.
 */
export const extractReddit: Extractor = async (url, signal) => {
  // A photo's own address, or Reddit's photo viewer (reddit.com/media?url=…).
  const photo = originalImage(url.pathname === '/media' ? (url.searchParams.get('url') ?? '') : url.href)
  if (photo) return [imageItem(photo, photo)]
  return readPost(await findPost(url, signal), signal)
}

type PostRef = { id: string; subreddit: string | null }

type PostInfo = { id?: string; url?: string; type?: string; nsfw?: boolean }

type Mp4 = {
  source?: { url?: string; bitrateBps?: number; videoCodec?: string; dimensions?: { width?: number; height?: number } }
}

/** Crossposts are followed to the original post, at most this many times. */
const MAX_HOPS = 2

async function findPost(url: URL, signal?: AbortSignal): Promise<PostRef> {
  const host = url.hostname.toLowerCase()
  if (host === 'redd.it' || host === 'www.redd.it') {
    const id = url.pathname.match(/^\/([a-z0-9]+)\/?$/i)?.[1]
    if (id) return { id: id.toLowerCase(), subreddit: null }
  }
  if (host === 'v.redd.it') {
    const videoId = url.pathname.match(/^\/(\w+)/)?.[1]
    if (videoId) return followRedirect(`https://www.reddit.com/video/${videoId}`, signal)
  }
  // Share links (/r/sub/s/code) redirect to the post.
  if (/^\/(?:r|u|user)\/[\w-]+\/s\/\w+/i.test(url.pathname)) {
    return followRedirect(`https://www.reddit.com${url.pathname}`, signal)
  }

  const post = postFromPath(url.pathname)
  if (!post) throw new ExtractError('Open the post itself and copy its link (it contains /comments/).')
  return post
}

function postFromPath(path: string): PostRef | null {
  const id = path.match(/\/(?:comments|gallery)\/([a-z0-9]+)/i)?.[1]
  if (!id) return null
  return { id: id.toLowerCase(), subreddit: path.match(/^\/r\/(\w+)\//i)?.[1] ?? null }
}

/** reddit.com answers these links with a redirect to the post, before any challenge. */
async function followRedirect(link: string, signal?: AbortSignal): Promise<PostRef> {
  const page = await fetchPage(link, signal)
  if (page.status === 429) throw new ExtractError(MESSAGES.rateLimited)
  const post = postFromPath(parseUrl(page.finalUrl)?.pathname ?? '')
  if (!post) throw new ExtractError("This link doesn't lead to a post anymore. Open the post and copy its link.")
  return post
}

async function readPost(ref: PostRef, signal?: AbortSignal, hops = 0): Promise<RawItem[]> {
  // The embed page ignores the subreddit, so any real one works when the link has none.
  const page = await fetchPage(`https://embed.reddit.com/r/${ref.subreddit ?? 'reddit'}/comments/${ref.id}/`, signal)
  if (page.status === 404) throw new ExtractError(MESSAGES.notFound)
  if (page.status === 429) throw new ExtractError(MESSAGES.rateLimited)
  if (page.status === 403) throw new ExtractError('Reddit refused the request. Wait a minute and try again.')
  if (page.status !== 200) throw new Error(`Reddit answered ${page.status}`)

  const html = page.text
  const post = postInfo(html, ref.id)
  // A missing, removed or private post still answers 200, with no post type.
  if (!post?.type) throw new ExtractError(MESSAGES.notFound)

  if (post.type === 'crosspost' && hops < MAX_HOPS) {
    const parent = await crosspostParent(post.url, signal)
    if (parent) return readPost(parent, signal, hops + 1)
  }

  const items = [...(await videos(html, signal)), ...gallery(html, ref.id)]
  if (!items.length) {
    const photo = originalImage(post.url ?? '')
    if (photo) items.push(imageItem(photo, mediaPreview(html) ?? photo))
  }
  const videoId = post.url?.match(/^https:\/\/v\.redd\.it\/(\w+)/)?.[1]
  if (!items.length && videoId) {
    const video = await dashVideo(`https://v.redd.it/${videoId}/`, mediaPreview(html), signal)
    if (video) items.push(video)
  }

  const reason = items.length ? null : emptyReason(post)
  if (reason) throw new ExtractError(reason)
  return items
}

/** The post's own details, from the analytics data Reddit attaches to the page. */
function postInfo(html: string, id: string): PostInfo | null {
  let found: PostInfo | null = null
  for (const [, value] of html.matchAll(/\sdata-faceplate-tracking-context="([^"]*)"/g)) {
    if (!value.includes(`t3_${id}`)) continue
    try {
      const post = (JSON.parse(decodeEntities(value)) as { post?: PostInfo }).post
      if (post?.id !== `t3_${id}`) continue
      if (post.type) return post
      found ??= post
    } catch {
      // not JSON; skip
    }
  }
  return found
}

/** A crosspost's url is the original post, or the original's video. Photos are read as they are. */
async function crosspostParent(link: string | undefined, signal?: AbortSignal): Promise<PostRef | null> {
  const url = parseUrl(link ?? '')
  if (!url) return null
  if (url.hostname === 'v.redd.it') return findPost(url, signal)
  return /(^|\.)reddit\.com$/.test(url.hostname) ? postFromPath(url.pathname) : null
}

/**
 * v.redd.it keeps video and sound in separate DASH files. Reddit's player also
 * gets ready-made MP4s with both ("packaged media"), signed for a few hours;
 * the largest of those is the one to save. Without them (some posts, and
 * videos inside text posts), the DASH picture and sound are merged when
 * saving, as yt-dlp does.
 */
async function videos(html: string, signal?: AbortSignal): Promise<RawItem[]> {
  const found = await Promise.all(
    startTags(html, 'shreddit-player[\\w-]*').map(
      (player) =>
        packagedVideo(player) ?? dashVideo(dashBase(attribute(player, 'src')), attribute(player, 'poster'), signal),
    ),
  )
  return found.filter((item): item is RawItem => item !== null)
}

function packagedVideo(player: string): RawItem | null {
  let mp4s: Mp4[] = []
  try {
    const packaged = JSON.parse(attribute(player, 'packaged-media-json') ?? '') as {
      playbackMp4s?: { permutations?: Mp4[] }
    }
    mp4s = packaged.playbackMp4s?.permutations ?? []
  } catch {
    return null
  }
  const playable = mp4s.filter((mp4) => mp4.source?.url?.startsWith('https://'))
  const h264 = playable.filter((mp4) => !mp4.source?.videoCodec || /264/.test(mp4.source.videoCodec))
  const best = (h264.length ? h264 : playable).sort(
    (a, b) => heightOf(b) - heightOf(a) || (b.source?.bitrateBps ?? 0) - (a.source?.bitrateBps ?? 0),
  )[0]?.source
  if (!best?.url) return null
  return {
    type: 'video',
    url: best.url,
    preview: attribute(player, 'poster'),
    width: toNumber(best.dimensions?.width),
    height: toNumber(best.dimensions?.height),
    ext: 'mp4',
  }
}

/**
 * The folder holding a video's DASH files, from its player's stream address:
 * v.redd.it/<id>/HLSPlaylist.m3u8, or for a video inside a text post,
 * v.redd.it/link/<post>/asset/<asset>/HLSPlaylist.m3u8.
 */
function dashBase(src: string | null): string | null {
  const url = parseUrl(src ?? '')
  if (!url || !/(^|\.)v\.redd\.it$/.test(url.hostname)) return null
  const folder = url.pathname.match(/^(\/[\w/]+\/)(?:HLS|DASH)Playlist\.\w+$/)?.[1]
  return folder ? `https://${url.hostname}${folder}` : null
}

function heightOf(mp4: Mp4): number {
  return toNumber(mp4.source?.dimensions?.height) ?? 0
}

/** Every page of a gallery. The page shows resized copies; the uploads sit on i.redd.it. */
function gallery(html: string, id: string): RawItem[] {
  const carousel = html.match(new RegExp(`<gallery-carousel\\b[^>]*\\spost-id="t3_${id}"[\\s\\S]*?</gallery-carousel>`))
    ?? html.match(/<gallery-carousel\b[\s\S]*?<\/gallery-carousel>/)
  if (!carousel) return []
  return carousel[0].split(/<li\b(?=[^>]*\sslot="page-\d+")/).slice(1).flatMap((page): RawItem[] => {
    const img = startTags(page, 'img')[0]
    const src = img ? (attribute(img, 'src') ?? '') : ''
    const original = originalImage(src)
    if (!img || !original) return []
    // GIFs are shown at full size; their smaller copies are in the srcset.
    const smaller = attribute(img, 'srcset')?.split(',').map((entry) => entry.trim().split(/\s+/)[0]).at(-1)
    return [imageItem(original, src.includes('preview.redd.it') ? src : (smaller ?? src))]
  })
}

/** The resized photo the embed shows for a single-photo post. */
function mediaPreview(html: string): string | null {
  const start = html.indexOf('<shreddit-aspect-ratio')
  const img = start < 0 ? null : startTags(html.slice(start), 'img')[0]
  return img ? attribute(img, 'src') : null
}

/** preview.redd.it/<title>-v0-<media id>.<ext>?… is a resized copy of i.redd.it/<media id>.<ext>. */
function originalImage(link: string): string | null {
  const url = parseUrl(link)
  if (url?.hostname !== 'i.redd.it' && url?.hostname !== 'preview.redd.it') return null
  const name = url.pathname.split('/').pop()?.match(/(?:^|-)([a-z0-9]+\.(?:jpe?g|png|gif|webp))$/i)?.[1]
  return name ? `https://i.redd.it/${name}` : null
}

function imageItem(url: string, preview: string): RawItem {
  return { type: 'image', url, preview, width: null, height: null, ext: imageExt(url) }
}

/**
 * A video from its DASH files: the sharpest picture, merged with the sound
 * when saving. The picture file plays (silently) in the card, and is what is
 * saved if merging fails. The manifest and files allow other sites, so they
 * are read directly.
 */
async function dashVideo(base: string | null, preview: string | null, signal?: AbortSignal): Promise<RawItem | null> {
  if (!base) return null
  const response = await fetch(`${base}DASHPlaylist.mpd`, { signal })
  if (!response.ok) return null
  const { video, audio } = readManifest(await response.text(), base)
  if (!video) return null
  const best = (audio && (await sharperRendition(video, signal))) || video
  return {
    type: 'video',
    url: video.url,
    preview,
    width: video.width,
    height: video.height,
    ext: 'mp4',
    ...(audio && { audio: { url: audio.url }, hd: { url: best.url, width: best.width, height: best.height } }),
  }
}

/** The tallest picture and the richest sound a DASH manifest lists. */
function readManifest(manifest: string, base: string): { video: Rendition | null; audio: Rendition | null } {
  const { videos, audios } = readDashManifest(manifest, base)
  const video = videos
    .filter((rendition) => rendition.height)
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || b.bandwidth - a.bandwidth)[0]
  const audio = audios.sort((a, b) => b.bandwidth - a.bandwidth)[0]
  return { video: video ?? null, audio: audio ?? null }
}

/** Reddit leaves its 1080p file out of the manifest when it tops out at 720p (as yt-dlp's fallback_url shows). */
const NEXT_RUNGS: [RegExp, string][] = [
  [/DASH_720\.mp4$/, 'DASH_1080.mp4'],
  [/DASH_4_8_M$/, 'DASH_9_6_M'], // older uploads, named by bitrate
]

/** The next size up, if the file exists; it is 1.5 times the size of the 720p one. */
async function sharperRendition(video: Rendition, signal?: AbortSignal): Promise<Rendition | null> {
  const rung = NEXT_RUNGS.find(([pattern]) => pattern.test(video.url))
  if (!rung) return null
  const url = video.url.replace(rung[0], rung[1])
  try {
    if (!(await fetch(url, { method: 'HEAD', signal })).ok) return null
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
  const scale = (value: number | null) => (value ? Math.round(value * 1.5) : null)
  return { ...video, url, width: scale(video.width), height: scale(video.height), bandwidth: video.bandwidth * 2 }
}

/** Why a post without photos or videos has none, when Reddit says. */
function emptyReason(post: PostInfo): string | null {
  if (post.nsfw) return 'This post is marked NSFW, and Reddit only shows it to signed-in adults.'
  const site = post.type === 'link' ? parseUrl(post.url ?? '')?.hostname.replace(/^www\./, '') : null
  if (!site || /(^|\.)(reddit\.com|redd\.it)$/.test(site)) return null
  return `This post links to ${site}. Open that link and paste it here instead.`
}

/** Start tags of the named elements. Quoted attribute values may contain ">". */
function startTags(html: string, name: string): string[] {
  return html.match(new RegExp(`<${name}(?=[\\s>/])(?:[^>"']|"[^"]*"|'[^']*')*>`, 'g')) ?? []
}

function attribute(tag: string, name: string): string | null {
  const value = tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
  return value === undefined ? null : decodeEntities(value)
}

function parseUrl(link: string): URL | null {
  try {
    return new URL(link)
  } catch {
    return null
  }
}
