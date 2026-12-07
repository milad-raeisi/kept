/** A file on the platform's servers, as yt-dlp lists a format: where it is and how to reach it. */
export type Stream = {
  url: string
  /** As on RawItem: a path on the relay that fetches the file, when `url` only works for whoever asked for it. */
  relayPath?: string
}

/** One photo, video or sound found in a post, before it gets an id and filename. */
export type RawItem = {
  /** 'audio' is a post's own sound, such as the music of a TikTok slideshow. */
  type: 'image' | 'video' | 'audio'
  /** Direct link to the full-quality file on the platform's CDN. For a video, the best single file with sound. */
  url: string
  /** A lighter image for the card, if the platform offers one. */
  preview: string | null
  width: number | null
  height: number | null
  ext: string
  /**
   * For CDN links that only work for whoever asked for them (YouTube's are
   * tied to the asker's IP address, TikTok's to a cookie set by the post's
   * page): a path on the relay, such as "/youtube?v=…", where the relay asks
   * again itself and serves the file. Saving and sharing go through it.
   */
  relayPath?: string
  /**
   * `url` doesn't work outside the platform's own pages at all (TikTok's), so
   * playing the file goes through `relayPath` too. Without it, the browser
   * plays `url` (YouTube's play fine; only their bytes can't be read).
   */
  relayOnly?: boolean
  /**
   * A video's sound as its own file, when the platform serves it that way
   * (yt-dlp's "bestaudio"). Saving the sound uses it; without it, the sound
   * is copied out of the video file.
   */
  audio?: Stream
  /**
   * A sharper picture-only file than `url` (yt-dlp's "bestvideo"). Saving
   * merges it with `audio` into one MP4; `url` still plays in the card and is
   * saved instead if merging fails. Ignored without `audio`.
   */
  hd?: Stream & { width: number | null; height: number | null }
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

/** One picture or sound file a DASH manifest lists. */
export type Rendition = { url: string; width: number | null; height: number | null; bandwidth: number; codecs: string }

/**
 * Every picture and sound file a DASH manifest lists as one whole file (a
 * BaseURL), like yt-dlp's _parse_mpd_formats. Relative addresses are resolved
 * against `base`. Read with regular expressions, which also work outside a browser.
 */
export function readDashManifest(manifest: string, base: string): { videos: Rendition[]; audios: Rendition[] } {
  const videos: Rendition[] = []
  const audios: Rendition[] = []
  const attribute = (attributes: string, name: string) => attributes.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1]
  for (const [, set, body] of manifest.matchAll(/<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/g)) {
    for (const [, attributes, inner] of body.matchAll(/<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/g)) {
      const file = inner.match(/<BaseURL>([^<]+)<\/BaseURL>/)?.[1]?.trim()
      if (!file) continue
      let url: string
      try {
        url = new URL(decodeEntities(file), base).href
      } catch {
        continue
      }
      const rendition: Rendition = {
        url,
        width: toNumber(attribute(attributes, 'width')),
        height: toNumber(attribute(attributes, 'height')),
        bandwidth: toNumber(attribute(attributes, 'bandwidth')) ?? 0,
        codecs: attribute(attributes, 'codecs') ?? attribute(set, 'codecs') ?? '',
      }
      const kind = `${set} ${attributes}`
      if (/contentType="audio"|mimeType="audio\//.test(kind)) audios.push(rendition)
      else if (/contentType="video"|mimeType="video\//.test(kind) || rendition.height) videos.push(rendition)
    }
  }
  return { videos, audios }
}

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }

/** Text with its HTML/XML character references (&amp;, &#39;, …) turned back into characters. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? entity
    const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity
  })
}

/** Whether this browser can play a type, by `<video>.canPlayType`. False outside a browser. */
export function canPlay(type: string): boolean {
  if (typeof document === 'undefined') return false
  return document.createElement('video').canPlayType(type) !== ''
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
