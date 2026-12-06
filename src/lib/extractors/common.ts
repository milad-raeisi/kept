/** One photo or video found in a post, before it gets an id and filename. */
export type RawItem = {
  type: 'image' | 'video'
  /** Direct link to the full-quality file on the platform's CDN. */
  url: string
  /** A lighter image for the card, if the platform offers one. */
  preview: string | null
  width: number | null
  height: number | null
  ext: string
  /**
   * For CDN links that only work for the IP address that asked for them
   * (YouTube's): a path on the relay, such as "/youtube?v=…", where the relay
   * asks again itself and serves the file. The browser can still play `url`,
   * but can't read its bytes, so saving and sharing go through this path.
   */
  relayPath?: string
}

export type Extractor = (url: URL, signal?: AbortSignal) => Promise<RawItem[]>

export const MESSAGES = {
  notFound: "This post doesn't exist or isn't public.",
  loginWall:
    'This post is private, removed, or the platform wants a login right now. If it opens in a private browser window, wait a minute and try again.',
  rateLimited: 'The platform is limiting requests right now. Wait a minute and try again.',
}

const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'avif'])

export function imageExt(url: string): string {
  const ext = new URL(url).pathname.split('.').pop()?.toLowerCase() ?? ''
  return IMAGE_EXTS.has(ext) ? ext : 'jpg'
}

export function toNumber(value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

type Sized = { width?: unknown; height?: unknown }

/** The largest entry; when sizes are unknown, the first (platforms list the largest first). */
export function largest<T extends Sized>(list: T[] | undefined | null): T | null {
  let best: T | null = null
  let bestArea = -1
  for (const entry of list ?? []) {
    const area = (toNumber(entry.width) ?? 0) * (toNumber(entry.height) ?? 0)
    if (area > bestArea) {
      best = entry
      bestArea = area
    }
  }
  return best
}
