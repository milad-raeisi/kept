import { extractInstagram } from './extractors/instagram'
import { extractLinkedIn } from './extractors/linkedin'
import { extractTwitter } from './extractors/twitter'
import type { Extractor, RawItem } from './extractors/common'
import { PLATFORMS, detectPlatform, parseLink, type Platform } from './platforms'
import { ExtractError } from './relay'

export { ExtractError }

export type MediaItem = RawItem & {
  id: string
  filename: string
}

export type ExtractResult = {
  platform: Platform
  items: MediaItem[]
}

const EXTRACTORS: Partial<Record<Platform, Extractor>> = {
  instagram: extractInstagram,
  twitter: extractTwitter,
  linkedin: extractLinkedIn,
}

const MAX_ITEMS = 50

/** Finds every photo and video in a post. Runs entirely in the browser. */
export async function extractMedia(link: string, signal?: AbortSignal): Promise<ExtractResult> {
  const url = parseLink(link)
  const platform = detectPlatform(link)
  if (!url || !platform) {
    throw new ExtractError("That site isn't supported yet. Use a link from one of the sites listed.")
  }
  const extractor = EXTRACTORS[platform]
  if (!extractor) throw new ExtractError(`${PLATFORMS[platform].label} links are coming soon.`)

  let raw: RawItem[]
  try {
    raw = await extractor(url, signal)
  } catch (error) {
    if (signal?.aborted || error instanceof ExtractError) throw error
    console.error(error)
    throw new ExtractError('Something went wrong reading this post. Try again in a moment.')
  }
  if (!raw.length) throw new ExtractError('This post has no photos or videos.')

  const slug = postSlug(url)
  return {
    platform,
    items: raw.slice(0, MAX_ITEMS).map((item, index) => ({
      ...item,
      id: `${platform}-${slug}-${index}`,
      filename: `${platform}-${slug}-${index + 1}.${item.ext}`.replace(/[^\w.-]/g, '_'),
    })),
  }
}

/** A short id for the post, for filenames: the tweet id, IG shortcode, … */
function postSlug(url: URL): string {
  const patterns = [
    /\/status(?:es)?\/(\d+)/, // x.com/user/status/123
    /\/(?:p|reels?|tv)\/([\w-]+)/, // instagram.com/p/ABC
    /(?:activity|ugcPost|share)[-:](\d+)/, // linkedin …activity-123 / urn:li:activity:123
  ]
  let path = url.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    // keep it encoded
  }
  for (const pattern of patterns) {
    const match = path.match(pattern)
    if (match) return match[1]
  }
  return 'post'
}
