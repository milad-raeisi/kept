import { ExtractError, fetchPage, type RelayedPage } from '@/lib/relay'
import {
  MESSAGES,
  canPlay,
  imageExt,
  largest,
  readDashManifest,
  toNumber,
  type Extractor,
  type RawItem,
  type Rendition,
} from './common'

type FbImage = { uri?: string; width?: number; height?: number }

type FbVideoUrls = {
  browser_native_hd_url?: string | null
  browser_native_sd_url?: string | null
  playable_url_quality_hd?: string | null
  playable_url?: string | null
  /** The DASH manifest's XML: separate picture and sound files (yt-dlp also reads dash_manifest). */
  dash_manifest_xml_string?: string | null
  dash_manifest?: string | null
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
    videoDeliveryResponseResult?: {
      progressive_urls?: FbProgressive[] | null
      dash_manifests?: ({ manifest_xml?: string | null } | null)[] | null
    } | null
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
 * A video also lists its picture and sound as separate DASH files, like
 * yt-dlp reads them: the sound alone, a sharper picture to merge with it, or
 * the only way to save a video that has no single MP4.
 */
export const extractFacebook: Extractor = async (link, signal) => {
  const url = embeddedPost(link)
  if (!isPostLink(url)) {
    throw new ExtractError('Open the video, reel, photo or post itself and copy its link.')
  }
  const page = await load(pageUrl(url), signal)
  const landed = new URL(page.finalUrl)

  const videoId = videoIdOf(landed) ?? videoIdOf(url)
  if (videoId) {
    const video = findVideo(page.text, videoId)
    if (!video) throw unavailable(page.text)
    return [await videoItem(video, signal)]
  }

  const photoId = photoIdOf(landed) ?? photoIdOf(url)
  if (photoId) {
    const photo = findPhoto(page.text, photoId)
    const item = photo && photoItem(photo)
    if (!item) throw unavailable(page.text)
    return [item]
  }

  const story = findStory(page.text)
  if (!story) throw unavailable(page.text)
  return storyItems(story, signal)
}

/**
 * The post an embed shows: /plugins/video.php?href=…, /plugins/post.php?href=…
 * and /video/embed?video_id=… (the forms yt-dlp accepts). Other links as they are.
 */
function embeddedPost(url: URL): URL {
  if (/^\/plugins\/(?:video|post)\.php$/.test(url.pathname)) {
    try {
      const inner = new URL(url.searchParams.get('href') ?? '', 'https://www.facebook.com')
      if (/(?:^|\.)(?:facebook|fb)\.com$|^fb\.watch$/i.test(inner.hostname)) return inner
    } catch {
      // not a link
    }
    return url
  }
  const id = /^\/video\/embed\/?$/.test(url.pathname) ? url.searchParams.get('video_id') : null
  return id && /^\d+$/.test(id) ? new URL(`https://www.facebook.com/watch/?v=${id}`) : url
}

/** Why the page holds no media: an age check (the flag yt-dlp reads), otherwise a login wall. */
function unavailable(html: string): ExtractError {
  if (/\\?"is_age_gated\\?":true/.test(html)) {
    return new ExtractError("Facebook only shows this to signed-in adults, so it can't be saved here.")
  }
  return new ExtractError(MESSAGES.loginWall)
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
  let withFile: FbMedia | null = null
  let fallback: FbMedia | null = null
  let manifest: string | null = null
  for (const node of objectsIn(html, `"${id}"`)) {
    const media = node as FbMedia
    if (media.id !== id && media.videoId !== id) continue
    manifest ??= manifestOf(media)
    if (videoUrls(media).length) withFile ??= media
    else if (media.videoDeliveryLegacyFields || media.videoDeliveryResponseFragment || manifestOf(media)) fallback ??= media
    if (withFile && manifest) break
  }
  const found = withFile ?? fallback
  // The manifest is sometimes on another copy of the same video in the page.
  return found && manifest && !manifestOf(found) ? { ...found, dash_manifest_xml_string: manifest } : found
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
  const own = await videoFiles(entry, signal)
  if (own) return own
  if (!entry.id) return null
  const page = await load(`https://www.facebook.com/watch/?v=${entry.id}`, signal)
  const video = findVideo(page.text, entry.id)
  const item = video && (await videoFiles(video, signal))
  if (!item) return null
  return { ...item, preview: item.preview ?? mediaUrl(entry.image?.uri) }
}

async function videoItem(media: FbMedia, signal?: AbortSignal): Promise<RawItem> {
  const item = await videoFiles(media, signal)
  if (!item) {
    throw new ExtractError("Facebook only offers this video as a stream right now, which can't be saved as one file.")
  }
  return item
}

/**
 * The video as one MP4 with sound, with its DASH sound alongside (for saving
 * the sound alone) and the DASH picture when that is sharper (merged with the
 * sound when saving). Without an MP4, the DASH picture and sound alone, as
 * yt-dlp merges them. Null when Facebook offers neither.
 */
async function videoFiles(media: FbMedia, signal?: AbortSignal): Promise<RawItem | null> {
  const preview = [media.preferred_thumbnail?.image?.uri, media.thumbnailImage?.uri, media.image?.uri]
    .map(mediaUrl)
    .find(Boolean) ?? null
  const dash = dashFiles(media)
  const url = await playableFile(videoUrls(media), signal)

  if (url) {
    const item: RawItem = { type: 'video', url, preview, ...fileSize(url, media), ext: 'mp4' }
    if (!dash.audio) return item
    item.audio = { url: dash.audio.url }
    // Only a picture known to be sharper: Facebook's own HD file is usually the best there is.
    if (dash.video && item.width && item.height && pixels(dash.video) > item.width * item.height) {
      item.hd = { url: dash.video.url, width: dash.video.width, height: dash.video.height }
    }
    return item
  }

  if (!dash.video || !dash.audio) return null
  const { width, height } = dash.video
  return {
    type: 'video',
    // Plays silently in the card; saving merges it with the sound.
    url: dash.video.url,
    preview,
    width,
    height,
    ext: 'mp4',
    audio: { url: dash.audio.url },
    hd: { url: dash.video.url, width, height },
  }
}

/** Single MP4 files with sound, best first: HD when Facebook offers it, then SD. */
function videoUrls(media: FbMedia): string[] {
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
  return [...new Set(candidates.filter(isMp4))]
}

function isMp4(value: unknown): value is string {
  return Boolean(mediaUrl(value)) && new URL(value as string).pathname.endsWith('.mp4')
}

/**
 * The first of the files this browser can play. Facebook's HD file is
 * sometimes AV1 or VP9 rather than H.264, which many iPhones can't play, while
 * its SD file stays H.264. A file's codec is read from its header. Outside a
 * browser, or when the header doesn't say, the first file.
 */
async function playableFile(urls: string[], signal?: AbortSignal): Promise<string | null> {
  if (typeof document === 'undefined') return urls[0] ?? null
  for (const [index, url] of urls.entries()) {
    // The last file is used either way.
    if (index === urls.length - 1) return url
    const format = await videoFormat(url, signal)
    if (!format || format.startsWith('avc') || canPlay(`video/mp4; codecs="${PROBES[format]}"`)) return url
  }
  return null
}

/** A typical codec string for each picture format an MP4 names, to ask the browser about. */
const PROBES: Record<string, string> = {
  avc1: 'avc1.640028',
  avc3: 'avc1.640028',
  hvc1: 'hvc1.1.6.L120.90',
  hev1: 'hvc1.1.6.L120.90',
  vp09: 'vp09.00.40.08',
  av01: 'av01.0.08M.08',
}

const HEAD_BYTES = 64 * 1024

/**
 * The picture format (avc1, vp09, av01, …) an MP4's sample description (stsd)
 * names, from the file's first 64 KB. Null when it isn't there (the index can
 * sit at the end) or the file can't be read.
 */
async function videoFormat(url: string, signal?: AbortSignal): Promise<string | null> {
  let head: Uint8Array
  try {
    const response = await fetch(url, { headers: { Range: `bytes=0-${HEAD_BYTES - 1}` }, referrerPolicy: 'no-referrer', signal })
    if (!response.ok || !response.body) return null
    head = await readHead(response.body)
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
  let text = ''
  for (const byte of head) text += String.fromCharCode(byte)
  // [size][stsd][version, flags][entry count][entry size][format]: the format is 16 bytes after "stsd".
  for (let index = text.indexOf('stsd'); index !== -1; index = text.indexOf('stsd', index + 4)) {
    const format = text.slice(index + 16, index + 20)
    if (Object.hasOwn(PROBES, format)) return format
  }
  return null
}

/** Up to HEAD_BYTES of a body, without reading the rest (a server may ignore the Range). */
async function readHead(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const head = new Uint8Array(HEAD_BYTES)
  let length = 0
  const reader = body.getReader()
  try {
    while (length < HEAD_BYTES) {
      const { done, value } = await reader.read()
      if (done) break
      const part = value.subarray(0, HEAD_BYTES - length)
      head.set(part, length)
      length += part.length
    }
  } finally {
    reader.cancel().catch(() => {})
  }
  return head.subarray(0, length)
}

/** The video's DASH manifest, wherever this copy of the video keeps it (the fields yt-dlp reads). */
function manifestOf(media: FbMedia): string | null {
  const listed = media.videoDeliveryResponseFragment?.videoDeliveryResponseResult?.dash_manifests ?? []
  const manifest = [
    media.videoDeliveryLegacyFields?.dash_manifest_xml_string,
    media.videoDeliveryLegacyFields?.dash_manifest,
    media.dash_manifest_xml_string,
    media.dash_manifest,
    ...listed.map((entry) => entry?.manifest_xml),
  ].find((value): value is string => typeof value === 'string' && value.trim() !== '')
  if (!manifest || manifest.trimStart().startsWith('<')) return manifest ?? null
  // Sometimes URL-encoded; yt-dlp decodes it the same way (unquote_plus).
  try {
    return decodeURIComponent(manifest.replace(/\+/g, ' '))
  } catch {
    return null
  }
}

/**
 * The sharpest picture this browser can play and the richest sound in the
 * video's DASH manifest. Each is one whole file on fbcdn.net, which allows
 * other sites. H.264 wins a tie; Facebook often lists only VP9 there.
 */
function dashFiles(media: FbMedia): { video: Rendition | null; audio: Rendition | null } {
  const manifest = manifestOf(media)
  if (!manifest) return { video: null, audio: null }
  const { videos, audios } = readDashManifest(manifest, 'https://www.facebook.com/')
  const isH264 = (rendition: Rendition) => rendition.codecs.startsWith('avc1')
  const playable = (rendition: Rendition) =>
    isH264(rendition) || (rendition.codecs !== '' && canPlay(`video/mp4; codecs="${rendition.codecs}"`))
  const video = videos
    .filter((rendition) => mediaUrl(rendition.url) && rendition.width && rendition.height && playable(rendition))
    .sort((a, b) => pixels(b) - pixels(a) || Number(isH264(b)) - Number(isH264(a)) || b.bandwidth - a.bandwidth)[0]
  const audio = audios.filter((rendition) => mediaUrl(rendition.url)).sort((a, b) => b.bandwidth - a.bandwidth)[0]
  return { video: video ?? null, audio: audio ?? null }
}

function pixels(rendition: Rendition): number {
  return (rendition.width ?? 0) * (rendition.height ?? 0)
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
