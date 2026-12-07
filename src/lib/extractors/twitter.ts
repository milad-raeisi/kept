import { ExtractError, RELAY_URL, fetchPage } from '@/lib/relay'
import { MESSAGES, imageExt, toNumber, type Extractor, type RawItem } from './common'

/**
 * X (Twitter) works straight from the browser: the public FxTwitter API
 * (api.fxtwitter.com) allows other sites, and so does X's media CDN.
 * If FxTwitter is down, X's own embed API is read through the relay.
 */
export const extractTwitter: Extractor = async (url, signal) => {
  const id = url.pathname.match(/\/status(?:es)?\/(\d+)/)?.[1]
  if (!id) throw new ExtractError('Open the post itself and copy its link (it contains /status/).')

  try {
    return await fromFxTwitter(id, signal)
  } catch (error) {
    if (signal?.aborted || error instanceof ExtractError || !RELAY_URL) throw error
    return fromSyndication(id, signal)
  }
}

type FxMedia = {
  type: 'photo' | 'video' | 'gif'
  url: string
  thumbnail_url?: string
  width?: number
  height?: number
}

type FxTweet = { media?: { all?: FxMedia[] }; quote?: FxTweet | null }

async function fromFxTwitter(id: string, signal?: AbortSignal): Promise<RawItem[]> {
  const response = await fetch(`https://api.fxtwitter.com/status/${id}`, { signal })
  const body = (await response.json().catch(() => null)) as { code?: number; tweet?: FxTweet } | null

  if (body?.code === 404) throw new ExtractError(MESSAGES.notFound)
  if (body?.code === 401) throw new ExtractError(MESSAGES.loginWall)
  // Anything else unexpected: FxTwitter is having trouble, try the fallback.
  if (body?.code !== 200 || !body.tweet) throw new Error(`FxTwitter answered ${response.status}`)

  // Like yt-dlp, a quoted post's media comes too, after the post's own.
  const media = [...(body.tweet.media?.all ?? []), ...(body.tweet.quote?.media?.all ?? [])]
  return media.filter((entry) => !isCardIcon(entry.url)).map((entry) =>
    entry.type === 'photo'
      ? {
          type: 'image',
          url: entry.url,
          preview: entry.url.replace(/name=\w+/, 'name=small'),
          width: toNumber(entry.width),
          height: toNumber(entry.height),
          ext: imageExt(entry.url),
        }
      : {
          type: 'video',
          url: entry.url,
          preview: entry.thumbnail_url ?? null,
          ...videoSize(entry.url, entry),
          ext: 'mp4',
        },
  )
}

/** An ad's app-store icon, which X lists with the video it promotes. */
function isCardIcon(url: string): boolean {
  return /\/card_img\//.test(url)
}

/**
 * The MP4's own size, from its address (…/vid/avc1/720x720/…). The post lists
 * the uploaded video's size, which can be larger than the file (yt-dlp does the same).
 */
function videoSize(url: string, listed: { width?: unknown; height?: unknown }): { width: number | null; height: number | null } {
  const [, width, height] = url.match(/\/(\d+)x(\d+)\//) ?? []
  if (width && height) return { width: toNumber(width), height: toNumber(height) }
  return { width: toNumber(listed.width), height: toNumber(listed.height) }
}

type SyndicationMedia = {
  type: 'photo' | 'video' | 'animated_gif'
  media_url_https: string
  original_info?: { width?: number; height?: number }
  video_info?: { variants?: { content_type: string; url: string; bitrate?: number }[] }
}

async function fromSyndication(id: string, signal?: AbortSignal): Promise<RawItem[]> {
  // The token X's own embed script sends along.
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '')
  const page = await fetchPage(
    `https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${token}&lang=en`,
    signal,
  )
  if (page.status === 404) throw new ExtractError(MESSAGES.notFound)
  if (page.status === 429) throw new ExtractError(MESSAGES.rateLimited)

  let data: SyndicationTweet | null = null
  try {
    data = JSON.parse(page.text)
  } catch {
    // handled below
  }
  if (data?.__typename === 'TweetTombstone') throw new ExtractError(MESSAGES.notFound)
  // A bad token or a hiccup answers 200 with {}: not a post without media.
  if (!data?.__typename) throw new Error('X sent an empty answer')

  // The post's own media, then a quoted post's, then the video of an ad's card.
  const media = [...(data.mediaDetails ?? []), ...(data.quoted_tweet?.mediaDetails ?? []), ...cardVideos(data.card)]
  return media.flatMap((media): RawItem[] => {
    const width = toNumber(media.original_info?.width)
    const height = toNumber(media.original_info?.height)
    if (media.type === 'photo') {
      if (isCardIcon(media.media_url_https)) return []
      return [{
        type: 'image',
        url: `${media.media_url_https}?name=orig`,
        preview: `${media.media_url_https}?name=small`,
        width,
        height,
        ext: imageExt(media.media_url_https),
      }]
    }
    const best = (media.video_info?.variants ?? [])
      .filter((variant) => variant.content_type === 'video/mp4')
      .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0]
    return best
      ? [{ type: 'video', url: best.url, preview: media.media_url_https, ...videoSize(best.url, { width, height }), ext: 'mp4' }]
      : []
  })
}

type SyndicationTweet = {
  __typename?: string
  mediaDetails?: SyndicationMedia[]
  quoted_tweet?: { mediaDetails?: SyndicationMedia[] } | null
  card?: { name?: string; binding_values?: { unified_card?: { string_value?: string } } } | null
}

/** A "unified card" (an ad or app promotion) keeps its video in JSON of its own (yt-dlp: twitter.py, unified_card). */
function cardVideos(card: SyndicationTweet['card']): SyndicationMedia[] {
  if (!card?.name?.endsWith('unified_card')) return []
  try {
    const unified = JSON.parse(card.binding_values?.unified_card?.string_value ?? '') as {
      media_entities?: Record<string, SyndicationMedia>
    }
    return Object.values(unified.media_entities ?? {}).filter((media) => media.type === 'video')
  } catch {
    return []
  }
}
