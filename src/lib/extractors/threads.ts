import { ExtractError, fetchPage, type RelayedPage } from '@/lib/relay'
import { MESSAGES, imageExt, largest, toNumber, type Extractor, type RawItem } from './common'

type Version = { url: string; width?: number; height?: number }

type ThreadsMedia = {
  code?: string
  media_type?: number
  video_versions?: Version[] | null
  image_versions2?: { candidates?: Version[] } | null
  original_width?: number
  original_height?: number
  carousel_media?: ThreadsMedia[] | null
}

/**
 * Threads: the post page carries the post as JSON (the same shapes as
 * Instagram) and can be read logged out through the relay. When it holds no
 * post (a login wall), the lighter embed page is read instead. The files on
 * fbcdn.net and cdninstagram.com allow other sites, so they load directly.
 */
export const extractThreads: Extractor = async (url, signal) => {
  const code = url.pathname.match(/\/(?:post|t)\/([\w-]+)/)?.[1]
  if (!code) throw new ExtractError('Open the post itself and copy its link (it contains /post/).')

  // threads.net and /t/ links redirect here; the username is optional.
  const path = url.pathname.match(/^\/@[\w.]+\/post\/[\w-]+/)?.[0] ?? `/t/${code}`
  const page = await load(`https://www.threads.com${path}`, signal)
  const post = findPost(page.text, code)
  if (post) return postItems(post)

  const embed = await load(`https://www.threads.com/t/${code}/embed/`, signal)
  const items = readEmbed(embed.text)
  if (!items) throw new ExtractError(MESSAGES.loginWall)
  return items
}

async function load(target: string, signal?: AbortSignal): Promise<RelayedPage> {
  const page = await fetchPage(target, signal)
  if (page.status === 429) throw new ExtractError(MESSAGES.rateLimited)
  // A post that doesn't exist (or isn't public) sends you home with ?error=invalid_post.
  if (page.status === 404 || new URL(page.finalUrl).searchParams.has('error')) {
    throw new ExtractError(MESSAGES.notFound)
  }
  if (page.status >= 400) throw new Error(`Threads answered ${page.status}`)
  return page
}

/** The post itself; the page also shows related posts. */
function findPost(html: string, code: string): ThreadsMedia | null {
  for (const [, json] of html.matchAll(/<script\b[^>]*>(\{[\s\S]*?\})<\/script>/g)) {
    if (!json.includes(`"${code}"`)) continue
    let data: unknown
    try {
      data = JSON.parse(json)
    } catch {
      continue
    }
    const stack = [data]
    while (stack.length) {
      const value = stack.pop()
      if (!value || typeof value !== 'object') continue
      const media = value as ThreadsMedia
      if (media.code === code && media.media_type !== undefined) return media
      stack.push(...(Array.isArray(value) ? value : Object.values(value)))
    }
  }
  return null
}

function postItems(post: ThreadsMedia): RawItem[] {
  const nodes = post.carousel_media?.length ? post.carousel_media : [post]
  return nodes.flatMap((node) => {
    const item = toItem(node)
    return item ? [item] : []
  })
}

function toItem(node: ThreadsMedia): RawItem | null {
  const images = (node.image_versions2?.candidates ?? []).filter((image) => isMediaUrl(image.url))
  const image = largest(images)
  const video = largest(node.video_versions?.filter((version) => isMediaUrl(version.url)))
  const best = video ?? image
  if (!best) return null

  const width = toNumber(best.width) ?? toNumber(node.original_width)
  const height = toNumber(best.height) ?? toNumber(node.original_height)
  const preview = image ? smallPreview(images, image) : null
  if (video) {
    return { type: 'video', url: video.url, preview: preview?.url ?? null, width, height, ext: 'mp4' }
  }
  return { type: 'image', url: best.url, preview: preview?.url ?? best.url, width, height, ext: fileExt(best.url) }
}

/** A ~480px version for the card, uncropped (the list also has square crops). */
function smallPreview(images: Version[], full: Version): Version | null {
  const ratio = (toNumber(full.width) ?? 1) / (toNumber(full.height) ?? 1)
  return images
    .filter((image) => (toNumber(image.width) ?? 0) >= 400)
    .filter((image) => Math.abs((toNumber(image.width) ?? 0) / (toNumber(image.height) ?? 1) - ratio) < 0.02)
    .sort((a, b) => (toNumber(a.width) ?? 0) - (toNumber(b.width) ?? 0))[0] ?? null
}

/**
 * The embed page lists the post's files as plain <img> and <video><source>
 * tags between the media box and the date line. Null when it shows no post.
 */
function readEmbed(html: string): RawItem[] | null {
  const end = html.indexOf('class="PostDateContainer"')
  if (end < 0) return null
  const start = html.search(/class="[^"]*\b(?:SoloMediaContainer|MediaScrollContainer)\b/)
  if (start < 0 || start > end) return []

  const items: RawItem[] = []
  for (const [, tag, src] of html.slice(start, end).matchAll(/<(source|img)\b[^>]*?\bsrc="([^"]+)"/g)) {
    const url = src.replaceAll('&amp;', '&')
    if (!isMediaUrl(url)) continue
    items.push(
      tag === 'source'
        ? { type: 'video', url, preview: null, width: null, height: null, ext: 'mp4' }
        : { type: 'image', url, preview: url, width: null, height: null, ext: fileExt(url) },
    )
  }
  return items
}

/** The served format: an stp "dst-jpg" transform wins over the path's .webp. */
function fileExt(url: string): string {
  return new URL(url).searchParams.get('stp')?.match(/(?:^|_)dst-(jpe?g|png|webp|avif|heic|gif)/)?.[1] ?? imageExt(url)
}

function isMediaUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return /^https:\/\/(?:[\w-]+\.)*(?:cdninstagram\.com|fbcdn\.net)\//i.test(value)
}
