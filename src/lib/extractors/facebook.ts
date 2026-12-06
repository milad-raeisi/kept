import { ExtractError, fetchPage, type RelayedPage } from '@/lib/relay'
import { MESSAGES, imageExt, largest, toNumber, type Extractor, type RawItem } from './common'

type FbImage = { uri?: string; width?: number; height?: number }

type FbVideoUrls = {
  browser_native_hd_url?: string | null
  browser_native_sd_url?: string | null
  playable_url_quality_hd?: string | null
  playable_url?: string | null
}

type FbProgressive = { progressive_url?: string; metadata?: { quality?: string } }

type FbMedia = FbVideoUrls & {
  __typename?: string
  id?: string
  videoId?: string
  width?: number
  height?: number
  image?: FbImage
  viewer_image?: FbImage
  photo_image?: FbImage
  preferred_thumbnail?: { image?: FbImage } | null
  thumbnailImage?: FbImage | null
  videoDeliveryLegacyFields?: FbVideoUrls | null
  videoDeliveryResponseFragment?: {
    videoDeliveryResponseResult?: { progressive_urls?: FbProgressive[] | null } | null
  } | null
}

type FbAlbum = { mediaset_token?: string; all_subattachments?: { count?: number; nodes?: unknown[] } }

type FbStory = {
  attachments?: { styles?: { attachment?: FbAlbum } }[]
  attached_story?: FbStory | null
}

/**
 * Facebook: the public page of a video, reel, photo or post carries its media
 * as JSON in <script> tags, and it can be read logged out through the relay.
 * Short links (fb.watch, /share/…) are plain redirects that the relay follows.
 * The MP4s and photos on fbcdn.net allow other sites, so files load directly.
 */
export const extractFacebook: Extractor = async (url, signal) => {
  if (!isPostLink(url)) {
    throw new ExtractError('Open the video, reel, photo or post itself and copy its link.')
  }
  const page = await load(pageUrl(url), signal)
  const landed = new URL(page.finalUrl)

  const videoId = videoIdOf(landed) ?? videoIdOf(url)
  if (videoId) return [videoItem(findVideo(page.text, videoId))]

  const photoId = photoIdOf(landed) ?? photoIdOf(url)
  if (photoId) {
    const photo = findPhoto(page.text, photoId)
    const item = photo && photoItem(photo)
    if (!item) throw new ExtractError(MESSAGES.loginWall)
    return [item]
  }

  const story = findStory(page.text)
  if (!story) throw new ExtractError(MESSAGES.loginWall)
  return storyItems(story, signal)
}

function isPostLink(url: URL): boolean {
  if (url.hostname === 'fb.watch') return /^\/[\w-]+/.test(url.pathname)
  if (videoIdOf(url) || photoIdOf(url)) return true
  return /\/(?:share|posts|permalink)\/|\/(?:story|permalink)\.php/.test(url.pathname)
}

/** m., web. and other subdomains all serve the same post on www. */
function pageUrl(url: URL): string {
  if (url.hostname === 'fb.watch') return `https://fb.watch${url.pathname}`
  return `https://www.facebook.com${url.pathname}${url.search}`
}

function videoIdOf(url: URL): string | null {
  const inPath = url.pathname.match(/\/(?:reels?\/|videos\/(?:[^/]+\/)?)(\d+)/)?.[1]
  if (inPath) return inPath
  if (!/^\/(?:watch|video\.php)/.test(url.pathname)) return null
  return url.searchParams.get('v')?.match(/^\d+$/)?.[0] ?? null
}

function photoIdOf(url: URL): string | null {
  const inPath = url.pathname.match(/\/photos\/(?:[^/]+\/)?(\d+)/)?.[1]
  if (inPath) return inPath
  if (!/^\/photo(?:\.php)?\/?$/.test(url.pathname)) return null
  return url.searchParams.get('fbid')?.match(/^\d+$/)?.[0] ?? null
}

async function load(target: string, signal?: AbortSignal): Promise<RelayedPage> {
  const page = await fetchPage(target, signal)
  if (page.status === 404) throw new ExtractError(MESSAGES.notFound)
  if (page.status === 429) throw new ExtractError(MESSAGES.rateLimited)
  if (page.status >= 400) throw new Error(`Facebook answered ${page.status}`)
  if (/^\/(?:login|checkpoint)\b/.test(new URL(page.finalUrl).pathname)) {
    throw new ExtractError(MESSAGES.loginWall)
  }
  return page
}

/** Every object in the page's JSON, from the <script> tags that mention `marker`. */
function* objectsIn(html: string, marker: string): Generator<Record<string, unknown>> {
  for (const [, json] of html.matchAll(/<script\b[^>]*>(\{[\s\S]*?\})<\/script>/g)) {
    if (!json.includes(marker)) continue
    let data: unknown
    try {
      data = JSON.parse(json)
    } catch {
      continue
    }
    yield* walk(data)
  }
}

/** Every object in a JSON tree, in document order. */
function* walk(root: unknown): Generator<Record<string, unknown>> {
  const stack = [root]
  while (stack.length) {
    const value = stack.pop()
    if (!value || typeof value !== 'object') continue
    const children = Array.isArray(value) ? value : Object.values(value)
    if (!Array.isArray(value)) yield value as Record<string, unknown>
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index])
  }
}

/** The video's own entry; pages also list other videos (a reel page shows the next reels). */
function findVideo(html: string, id: string): FbMedia | null {
  let fallback: FbMedia | null = null
  for (const node of objectsIn(html, `"${id}"`)) {
    const media = node as FbMedia
    if (media.id !== id && media.videoId !== id) continue
    if (videoUrl(media)) return media
    if (media.videoDeliveryLegacyFields || media.videoDeliveryResponseFragment) fallback ??= media
  }
  return fallback
}

function findPhoto(html: string, id: string): FbMedia | null {
  let best: FbMedia | null = null
  for (const node of objectsIn(html, `"${id}"`)) {
    const media = node as FbMedia
    if (media.__typename !== 'Photo' || media.id !== id) continue
    if (area(fullImage(media)) > area(best && fullImage(best))) best = media
  }
  return best
}

/** The post itself; the page also shows the page's recent posts around it. */
function findStory(html: string): FbStory | null {
  for (const node of objectsIn(html, '"node_v2"')) {
    const story = node.node_v2
    if (story && typeof story === 'object') return story as FbStory
  }
  return null
}

async function storyItems(story: FbStory, signal?: AbortSignal): Promise<RawItem[]> {
  const media = (await fullAlbum(story, signal)) ?? storyMedia(story)
  const items = await Promise.all(
    media.map((entry) => (entry.__typename === 'Video' ? albumVideo(entry, signal) : photoItem(entry))),
  )
  return items.filter((item): item is RawItem => item !== null)
}

/** Photos and videos attached to the post (or to the post it shares), each once, in order. */
function storyMedia(story: FbStory): FbMedia[] {
  const found = new Map<string, FbMedia>()
  for (const node of walk([story.attachments, story.attached_story?.attachments])) {
    const media = node as FbMedia
    if ((media.__typename !== 'Photo' && media.__typename !== 'Video') || !media.id) continue
    // The same item appears more than once, sometimes with only its id.
    found.set(media.id, { ...found.get(media.id), ...media })
  }
  return [...found.values()]
}

/** A post with more than five items only shows five; its album page lists them all. */
async function fullAlbum(story: FbStory, signal?: AbortSignal): Promise<FbMedia[] | null> {
  for (const attachment of story.attachments ?? []) {
    const album = attachment.styles?.attachment
    const shown = album?.all_subattachments?.nodes?.length ?? 0
    if (!album?.mediaset_token || (album.all_subattachments?.count ?? 0) <= shown) continue

    const page = await load(`https://www.facebook.com/media/set/?set=${encodeURIComponent(album.mediaset_token)}`, signal)
    for (const node of objectsIn(page.text, '"album"')) {
      const edges = (node.album as { media?: { edges?: { node?: FbMedia }[] } } | null)?.media?.edges
      const media = edges?.flatMap((edge) => (edge.node ? [edge.node] : []))
      if (media?.length) return media
    }
  }
  return null
}

/** Videos inside an album carry no files; each one's own page does. */
async function albumVideo(entry: FbMedia, signal?: AbortSignal): Promise<RawItem | null> {
  if (videoUrl(entry)) return videoItem(entry)
  if (!entry.id) return null
  const page = await load(`https://www.facebook.com/watch/?v=${entry.id}`, signal)
  const video = findVideo(page.text, entry.id)
  if (!video || !videoUrl(video)) return null
  const item = videoItem(video)
  return { ...item, preview: item.preview ?? mediaUrl(entry.image?.uri) }
}

function videoItem(media: FbMedia | null): RawItem {
  if (!media) throw new ExtractError(MESSAGES.loginWall)
  const url = videoUrl(media)
  if (!url) {
    throw new ExtractError("Facebook only offers this video as a stream right now, which can't be saved as one file.")
  }
  const preview = [media.preferred_thumbnail?.image?.uri, media.thumbnailImage?.uri, media.image?.uri]
    .map(mediaUrl)
    .find(Boolean)
  return { type: 'video', url, preview: preview ?? null, ...fileSize(url, media), ext: 'mp4' }
}

/** The best single MP4 file (with sound): HD when Facebook offers it, otherwise SD. */
function videoUrl(media: FbMedia): string | null {
  const legacy = media.videoDeliveryLegacyFields ?? {}
  const progressive = media.videoDeliveryResponseFragment?.videoDeliveryResponseResult?.progressive_urls ?? []
  const quality = (name: string) =>
    progressive.find((entry) => entry.metadata?.quality?.toUpperCase() === name)?.progressive_url
  const candidates = [
    legacy.browser_native_hd_url,
    media.browser_native_hd_url,
    media.playable_url_quality_hd,
    quality('HD'),
    legacy.browser_native_sd_url,
    media.browser_native_sd_url,
    media.playable_url,
    quality('SD'),
  ]
  return candidates.find(isMp4) ?? null
}

function isMp4(value: unknown): value is string {
  return Boolean(mediaUrl(value)) && new URL(value as string).pathname.endsWith('.mp4')
}

/**
 * The MP4's own size. The post lists the original upload's size; the file is
 * scaled to the short side named in its URL's efg tag ("…C3.720…").
 */
function fileSize(url: string, media: FbMedia): { width: number | null; height: number | null } {
  const width = toNumber(media.width)
  const height = toNumber(media.height)
  let shortSide: number | null = null
  try {
    const tag = JSON.parse(atob(new URL(url).searchParams.get('efg') ?? '')).vencode_tag
    shortSide = toNumber(String(tag).match(/\.C\d+\.(\d+)\./)?.[1])
  } catch {
    // no readable tag
  }
  if (!width || !height || !shortSide) return { width: null, height: null }
  const scale = Math.min(1, shortSide / Math.min(width, height))
  return { width: Math.round(width * scale), height: Math.round(height * scale) }
}

function photoItem(media: FbMedia): RawItem | null {
  const full = fullImage(media)
  if (!full) return null
  // The smallest version at least 400px wide is plenty for the card.
  const preview = images(media)
    .filter((image) => (toNumber(image.width) ?? 0) >= 400)
    .sort((a, b) => (toNumber(a.width) ?? 0) - (toNumber(b.width) ?? 0))[0]
  return {
    type: 'image',
    url: full.uri,
    preview: preview?.uri ?? full.uri,
    width: toNumber(full.width),
    height: toNumber(full.height),
    ext: imageExt(full.uri),
  }
}

type Image = FbImage & { uri: string }

function images(media: FbMedia): Image[] {
  return [media.photo_image, media.viewer_image, media.image].filter((image): image is Image =>
    Boolean(mediaUrl(image?.uri)),
  )
}

function fullImage(media: FbMedia): Image | null {
  return largest(images(media))
}

function area(image: FbImage | null): number {
  return image ? (toNumber(image.width) ?? 0) * (toNumber(image.height) ?? 0) : -1
}

function mediaUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return /^https:\/\/(?:[\w-]+\.)*fbcdn\.net\//i.test(value) ? value : null
}
