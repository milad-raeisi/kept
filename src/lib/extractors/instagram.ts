import { ExtractError, fetchPage } from '@/lib/relay'
import { MESSAGES, imageExt, largest, toNumber, type Extractor, type RawItem } from './common'

type Version = { url: string; width?: number; height?: number }

type InstagramMedia = {
  video_versions?: Version[]
  image_versions2?: { candidates?: Version[] }
  original_width?: number
  original_height?: number
  carousel_media?: InstagramMedia[]
}

/**
 * Instagram: the public post page carries the post's data as JSON inside
 * <script data-sjs> tags (the same data yt-dlp reads). The page is fetched
 * through the relay; the files themselves load straight from Instagram's CDN.
 */
export const extractInstagram: Extractor = async (url, signal) => {
  const shortcode = url.pathname.match(/\/(?:p|reels?|tv)\/([\w-]+)/)?.[1]
  if (!shortcode) {
    throw new ExtractError('Open the post or reel itself and copy its link (it contains /p/ or /reel/).')
  }

  const page = await fetchPage(`https://www.instagram.com/p/${shortcode}/`, signal)
  if (page.status === 404) throw new ExtractError(MESSAGES.notFound)
  if (page.status === 429) throw new ExtractError(MESSAGES.rateLimited)
  const landedOn = new URL(page.finalUrl).pathname
  if (landedOn.startsWith('/accounts/login') || landedOn === '/') {
    throw new ExtractError(MESSAGES.loginWall)
  }

  const post = findPost(page.text)
  if (!post) throw new ExtractError(MESSAGES.loginWall)

  const nodes = post.carousel_media?.length ? post.carousel_media : [post]
  return nodes.flatMap((node) => {
    const item = toItem(node)
    return item ? [item] : []
  })
}

function findPost(html: string): InstagramMedia | null {
  for (const [, json] of html.matchAll(/<script\b[^>]*\bdata-sjs\b[^>]*>(\{[\s\S]*?\})<\/script>/g)) {
    if (!json.includes('xig_polaris_media')) continue
    let data: unknown
    try {
      data = JSON.parse(json)
    } catch {
      continue
    }
    for (const media of valuesOf(data, 'xig_polaris_media')) {
      const post = (media as { if_not_gated_logged_out?: InstagramMedia } | null)?.if_not_gated_logged_out
      if (post && typeof post === 'object') return post
    }
  }
  return null
}

/** Every value stored under `key`, anywhere in a JSON tree. */
function* valuesOf(root: unknown, key: string): Generator<unknown> {
  const stack: unknown[] = [root]
  while (stack.length) {
    const value = stack.pop()
    if (Array.isArray(value)) stack.push(...value)
    else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>
      if (key in record) yield record[key]
      stack.push(...Object.values(record))
    }
  }
}

function toItem(node: InstagramMedia): RawItem | null {
  const images = node.image_versions2?.candidates ?? []
  const image = largest(images)
  const video = largest(node.video_versions)
  const best = video ?? image
  if (!best) return null

  const width = toNumber(best.width) ?? toNumber(node.original_width)
  const height = toNumber(best.height) ?? toNumber(node.original_height)
  // A ~480px version is plenty for the card.
  const preview = [...images]
    .filter((candidate) => (toNumber(candidate.width) ?? 0) >= 400)
    .sort((a, b) => (toNumber(a.width) ?? 0) - (toNumber(b.width) ?? 0))[0]

  if (video) {
    return { type: 'video', url: video.url, preview: image?.url ?? null, width, height, ext: 'mp4' }
  }
  return {
    type: 'image',
    url: best.url,
    preview: preview?.url ?? best.url,
    width,
    height,
    ext: imageExt(best.url),
  }
}
