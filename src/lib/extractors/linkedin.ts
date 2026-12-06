import { ExtractError, fetchPage } from '@/lib/relay'
import { MESSAGES, type Extractor, type RawItem } from './common'

type VideoSource = { src?: string; type?: string; 'data-bitrate'?: number }

/**
 * LinkedIn: the public post page lists its videos in <video data-sources>
 * and its photos as "feedshare" images. The page is fetched through the relay
 * and read with DOMParser (which runs no scripts and loads no images).
 */
export const extractLinkedIn: Extractor = async (url, signal) => {
  if (!/\/(posts|feed\/update|embed\/feed\/update)\//.test(url.pathname)) {
    throw new ExtractError('Open the post itself and copy its link (it contains /posts/ or /feed/update/).')
  }

  const page = await fetchPage(`https://www.linkedin.com${url.pathname}`, signal)
  if (page.status === 404) throw new ExtractError(MESSAGES.notFound)
  if (page.status === 429) throw new ExtractError(MESSAGES.rateLimited)
  if (page.status === 999 || page.status === 403) {
    throw new ExtractError('LinkedIn refused the request. Wait a minute and try again.')
  }
  if (/\/(login|authwall|checkpoint)/.test(new URL(page.finalUrl).pathname)) {
    throw new ExtractError(MESSAGES.loginWall)
  }

  const doc = new DOMParser().parseFromString(page.text, 'text/html')
  // Only the post itself, not the "more posts" around it.
  const post = doc.querySelector('article[class*="main-feed-activity-card"]') ?? doc.body
  const items: RawItem[] = []

  for (const video of post.querySelectorAll('video[data-sources]')) {
    let sources: VideoSource[] = []
    try {
      sources = JSON.parse(video.getAttribute('data-sources') ?? '[]')
    } catch {
      continue
    }
    const best = sources
      .filter((source) => source.src && (!source.type || source.type.includes('mp4')))
      .sort((a, b) => (b['data-bitrate'] ?? 0) - (a['data-bitrate'] ?? 0))[0]
    if (best?.src) {
      items.push({
        type: 'video',
        url: best.src,
        preview: video.getAttribute('data-poster-url'),
        width: null,
        height: null,
        ext: 'mp4',
      })
    }
  }

  // Each photo appears in several sizes ("feedshare-shrink_800", "_2048", …).
  const photos = new Map<string, { size: number; url: string }>()
  for (const element of post.querySelectorAll('[src*="feedshare-shrink"], [data-delayed-url*="feedshare-shrink"]')) {
    for (const link of [element.getAttribute('src'), element.getAttribute('data-delayed-url')]) {
      const match = link?.match(/\/image\/(?:v2\/)?([^/]+)\/feedshare-shrink_(\d+)/)
      if (!link || !match) continue
      const [, asset, size] = match
      if ((photos.get(asset)?.size ?? -1) < Number(size)) photos.set(asset, { size: Number(size), url: link })
    }
  }
  for (const { url: photo } of photos.values()) {
    items.push({ type: 'image', url: photo, preview: photo, width: null, height: null, ext: 'jpg' })
  }

  if (!items.length) {
    const ogImage = doc.querySelector('meta[property="og:image"]')?.getAttribute('content')
    if (ogImage?.includes('feedshare')) {
      items.push({ type: 'image', url: ogImage, preview: ogImage, width: null, height: null, ext: 'jpg' })
    }
  }
  return items
}
