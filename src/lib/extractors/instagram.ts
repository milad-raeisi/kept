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

type EmbedMedia = {
  shortcode?: string
  is_video?: boolean
  display_url?: string
  video_url?: string
  dimensions?: { width?: number; height?: number }
  edge_sidecar_to_children?: { edges: { node: EmbedMedia }[] }
}

export const extractInstagram: Extractor = async (url, signal) => {
  const postPath = url.pathname.match(/\/(p|reels?|tv)\/([\w-]+)(?:\/|$)/)
  if (!postPath) {
    throw new ExtractError('Open the post or reel itself and copy its link (it contains /p/ or /reel/).')
  }
  const [, kind, shortcode] = postPath
  const permalink = `https://www.instagram.com/${kind === 'reels' ? 'reel' : kind}/${shortcode}/`
  const embed = await fetchPage(`${permalink}embed/`, signal)
  if (embed.status === 429) throw new ExtractError(MESSAGES.rateLimited)
  if (embed.status === 200 && new URL(embed.finalUrl).pathname.endsWith('/embed/')) {
    const items = readEmbed(embed.text, shortcode)
    if (items.length) return items
  }

  // Some public posts expose media in the full page only.
  const page = await fetchPage(permalink, signal)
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

/** Instagram serializes the embed context as a JSON string inside its bootstrap script. */
function readEmbed(html: string, shortcode: string): RawItem[] {
  for (const [, literal] of html.matchAll(/"contextJSON"\s*:\s*("(?:[^"\\]|\\.)*")/g)) {
    let data: {
      context?: { shortcode?: string; copyright_blocked?: boolean }
      gql_data?: { shortcode_media?: EmbedMedia }
    } | null
    try {
      data = JSON.parse(JSON.parse(literal))
    } catch {
      continue
    }
    if (data?.context?.shortcode !== shortcode) continue
    if (data.context.copyright_blocked) throw new ExtractError(MESSAGES.notFound)
    const media = data.gql_data?.shortcode_media
    if (media?.shortcode !== shortcode) continue
    const nodes = media.edge_sidecar_to_children?.edges.map(edge => edge.node) ?? [media]
    return nodes.flatMap((node): RawItem[] => {
      const url = node.is_video ? node.video_url : node.display_url
      if (!isMediaUrl(url)) return []
      return [{
        type: node.is_video ? 'video' : 'image',
        url,
        preview: isMediaUrl(node.display_url) ? node.display_url : null,
        width: toNumber(node.dimensions?.width),
        height: toNumber(node.dimensions?.height),
        ext: node.is_video ? 'mp4' : imageExt(url),
      }]
    })
  }

  // A single-photo embed has no contextJSON. Its image is inside the post link.
  if (!html.includes('data-media-type="GraphImage"')) return []
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const post = doc.querySelector('.Embed[data-media-type="GraphImage"] a.EmbeddedMedia')
  const href = post?.getAttribute('href')
  const url = post?.querySelector('img.EmbeddedMediaImage')?.getAttribute('src')
  if (!href || href.split('?')[0] !== `https://www.instagram.com/p/${shortcode}/` || !isMediaUrl(url)) return []
  return [{ type: 'image', url, preview: url, width: null, height: null, ext: imageExt(url) }]
}

function isMediaUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return /^https:\/\/(?:[\w-]+\.)*(?:cdninstagram\.com|fbcdn\.net)\//i.test(value)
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
