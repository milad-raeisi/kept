import { ExtractError, fetchPage } from '@/lib/relay'
import { MESSAGES, imageExt, toNumber, type Extractor, type RawItem } from './common'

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

  const items = [...videos(html), ...gallery(html, ref.id)]
  if (!items.length) {
    const photo = originalImage(post.url ?? '')
    if (photo) items.push(imageItem(photo, mediaPreview(html) ?? photo))
  }
  const videoId = post.url?.match(/^https:\/\/v\.redd\.it\/(\w+)/)?.[1]
  if (!items.length && videoId) items.push(...(await silentVideo(videoId, mediaPreview(html), signal)))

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
      const post = (JSON.parse(decodeHtml(value)) as { post?: PostInfo }).post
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
 * the largest of those is the one to save.
 */
function videos(html: string): RawItem[] {
  return startTags(html, 'shreddit-player[\\w-]*').flatMap((player): RawItem[] => {
    let mp4s: Mp4[] = []
    try {
      const packaged = JSON.parse(attribute(player, 'packaged-media-json') ?? '') as {
        playbackMp4s?: { permutations?: Mp4[] }
      }
      mp4s = packaged.playbackMp4s?.permutations ?? []
    } catch {
      return []
    }
    const playable = mp4s.filter((mp4) => mp4.source?.url?.startsWith('https://'))
    const h264 = playable.filter((mp4) => !mp4.source?.videoCodec || /264/.test(mp4.source.videoCodec))
    const best = (h264.length ? h264 : playable).sort(
      (a, b) => heightOf(b) - heightOf(a) || (b.source?.bitrateBps ?? 0) - (a.source?.bitrateBps ?? 0),
    )[0]?.source
    if (!best?.url) return []
    return [{
      type: 'video',
      url: best.url,
      preview: attribute(player, 'poster'),
      width: toNumber(best.dimensions?.width),
      height: toNumber(best.dimensions?.height),
      ext: 'mp4',
    }]
  })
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
 * Without packaged MP4s, the largest DASH video file, which has no sound.
 * The manifest allows other sites, so it is read directly.
 */
async function silentVideo(videoId: string, preview: string | null, signal?: AbortSignal): Promise<RawItem[]> {
  const response = await fetch(`https://v.redd.it/${videoId}/DASHPlaylist.mpd`, { signal })
  if (!response.ok) return []
  const manifest = await response.text()
  let best: RawItem | null = null
  for (const [, attributes, file] of manifest.matchAll(/<Representation\b([^>]*)>\s*<BaseURL>([^<]+)<\/BaseURL>/g)) {
    const height = toNumber(attributes.match(/\bheight="(\d+)"/)?.[1])
    if (!height || !attributes.includes('video') || (best?.height ?? 0) >= height) continue
    best = {
      type: 'video',
      url: `https://v.redd.it/${videoId}/${file.trim()}`,
      preview,
      width: toNumber(attributes.match(/\bwidth="(\d+)"/)?.[1]),
      height,
      ext: 'mp4',
    }
  }
  return best ? [best] : []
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
  return value === undefined ? null : decodeHtml(value)
}

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }

function decodeHtml(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? entity
    const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity
  })
}

function parseUrl(link: string): URL | null {
  try {
    return new URL(link)
  } catch {
    return null
  }
}
