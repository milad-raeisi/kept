import { extractBluesky } from './extractors/bluesky'
import { extractFacebook } from './extractors/facebook'
import { extractInstagram } from './extractors/instagram'
import { extractLinkedIn } from './extractors/linkedin'
import { extractPinterest } from './extractors/pinterest'
import { extractReddit } from './extractors/reddit'
import { extractThreads } from './extractors/threads'
import { extractTikTok } from './extractors/tiktok'
import { extractTwitter } from './extractors/twitter'
import { extractYouTube, youtubeVideoId } from './extractors/youtube'
import type { Extractor, RawItem } from './extractors/common'
import { detectPlatform, parseLink, type Platform } from './platforms'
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

const EXTRACTORS: Record<Platform, Extractor> = {
  instagram: extractInstagram,
  youtube: extractYouTube,
  twitter: extractTwitter,
  tiktok: extractTikTok,
  facebook: extractFacebook,
  linkedin: extractLinkedIn,
  threads: extractThreads,
  pinterest: extractPinterest,
  reddit: extractReddit,
  bluesky: extractBluesky,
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

  let raw: RawItem[]
  try {
    raw = await extractor(url, signal)
  } catch (error) {
    if (signal?.aborted || error instanceof ExtractError) throw error
    console.error(error)
    throw new ExtractError('Something went wrong reading this post. Try again in a moment.')
  }
  if (!raw.length) throw new ExtractError('This post has no photos or videos.')

  // A YouTube video's id is in the query or the host (youtu.be), not the path.
  const slug = (platform === 'youtube' ? youtubeVideoId(url) : null) ?? postSlug(platform, url)
  return {
    platform,
    items: raw.slice(0, MAX_ITEMS).map((item, index) => ({
      ...item,
      id: `${platform}-${slug}-${index}`,
      filename: `${platform}-${slug}-${index + 1}.${item.ext}`.replace(/[^\w.-]/g, '_'),
    })),
  }
}

/**
 * Where each platform keeps the post's id in its links, for filenames: the
 * tweet id, the Instagram shortcode, … Matched against the path and query.
 */
const SLUG_PATTERNS: Partial<Record<Platform, RegExp[]>> = {
  instagram: [/\/(?:p|reels?|tv)\/([\w-]+)/],
  twitter: [/\/status(?:es)?\/(\d+)/],
  tiktok: [
    /\/(?:video|photo|v)\/(\d+)/, // /@user/video/<id>, /@user/photo/<id>, m.tiktok.com/v/<id>.html
    /^\/(?:t\/)?([\w-]+)\/?(?:\?|$)/, // vm.tiktok.com/<code>, vt.tiktok.com/<code>, tiktok.com/t/<code>
  ],
  facebook: [
    /\/videos\/(?:[^/?#]+\/)?(\d+)/, // /<page>/videos/<slug>/<id>
    /\/reels?\/(\d+)/,
    /[?&](?:v|fbid|story_fbid)=(\d+)/, // watch?v=, photo?fbid=, permalink.php?story_fbid=
    /\/photos\/(?:[^/?#]+\/)?(\d+)/,
    /\/(?:posts|permalink)\/([\w-]{1,24})/, // pfbid… ids run to ~60 characters
    /\/share\/(?:[vrp]\/)?([\w-]+)/,
    /^\/([\w-]+)/, // fb.watch/<code>
  ],
  linkedin: [/(?:activity|ugcPost|share)[-:](\d+)/], // …activity-123 / urn:li:activity:123
  threads: [/\/(?:post|t)\/([\w-]+)/],
  pinterest: [
    /\/pin\/(?:[\w-]*--)?(\d+)/, // /pin/123 or /pin/title--123
    /^\/([\w-]+)\/?$/, // pin.it/<code>
  ],
  reddit: [
    /\/(?:comments|gallery)\/([a-z0-9]+)/i,
    /^\/([\w-]+)\/?$/, // redd.it/<id>, v.redd.it/<id>
  ],
  bluesky: [/\/post\/([\w.:~-]+)/], // bsky.app/profile/<handle>/post/<rkey>
}

/** A short id for the post, for filenames, or "post". */
function postSlug(platform: Platform, url: URL): string {
  let path = url.pathname + url.search
  try {
    path = decodeURIComponent(path)
  } catch {
    // keep it encoded
  }
  for (const pattern of SLUG_PATTERNS[platform] ?? []) {
    const match = path.match(pattern)
    if (match) return match[1]
  }
  return 'post'
}
