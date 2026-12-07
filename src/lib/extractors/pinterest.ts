import { ExtractError, RELAY_URL, fetchPage, type RelayedPage } from '@/lib/relay'
import { MESSAGES, imageExt, toNumber, type Extractor, type RawItem } from './common'

/**
 * Pinterest: the widgets API behind Pinterest's own embeds allows other sites,
 * so pins are read straight from the browser. It lists videos and story pages
 * with their original files, but a plain photo only up to 564px wide; that
 * photo's original comes from the pin page, read through the relay.
 * Pinterest's CDNs only allow Pinterest's own sites, so files download through
 * the relay too.
 */
export const extractPinterest: Extractor = async (url, signal) => {
  let id = pinId(url.pathname)
  let page: RelayedPage | null = null
  if (!id && url.hostname.toLowerCase() === 'pin.it') {
    // Short links redirect to the pin page, which is kept for the photo's original.
    page = await fetchPage(url.href, signal)
    id = pinId(new URL(page.finalUrl).pathname)
    if (!id) throw new ExtractError("This pin.it link doesn't lead to a pin anymore. Open the pin and copy its link.")
  }
  if (!id) throw new ExtractError('Open the pin itself and copy its link (it contains /pin/).')

  const widgetPin = await getPin(id, signal)
  // The widgets API misses some pins that the resource API (yt-dlp's source) has.
  const resource = widgetPin ? null : await resourcePin(id, signal)
  const pin = widgetPin ?? resource
  if (!pin) throw new ExtractError(MESSAGES.notFound)
  const preview = pin.images?.['564x']?.url ?? null
  const pages = pin.story_pin_data?.pages ?? []
  const found = pages.length ? pages.flatMap(pageMedia) : [videoFrom(pin.videos?.video_list, preview)]
  const items = found.filter((item): item is RawItem => item !== null && item !== 'stream')
  if (items.length) return items
  if (found.includes('stream')) {
    throw new ExtractError("Pinterest only offers this video as a stream (HLS), which can't be saved as one file.")
  }

  // A photo's original, with its size, from the resource API; failing that, from the pin page.
  const original = (resource ?? (await resourcePin(id, signal)))?.images?.orig
  if (original?.url && /^https:\/\/i\.pinimg\.com\//.test(original.url)) {
    return [{
      type: 'image',
      url: original.url,
      preview: preview ?? original.url,
      width: toNumber(original.width),
      height: toNumber(original.height),
      ext: imageExt(original.url),
    }]
  }
  const photo = await photoOf(pin, id, page, signal)
  return photo ? [photo] : []
}

/** The pin from Pinterest's resource API, read through the relay (it needs a header and allows no other sites). */
async function resourcePin(id: string, signal?: AbortSignal): Promise<Pin | null> {
  if (!RELAY_URL) return null
  try {
    const response = await fetch(`${RELAY_URL}/pinterest?id=${id}`, { signal })
    if (!response.ok) return null
    const body = (await response.json()) as { resource_response?: { data?: Pin | null } }
    const pin = body.resource_response?.data
    return pin && typeof pin === 'object' && !pin.error ? pin : null
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
}

type PinImage = { url?: string; width?: number; height?: number }

type VideoList = Record<string, (PinImage & { thumbnail?: string }) | null>

type Block = {
  type?: string
  image?: { images?: Record<string, PinImage> } | null
  video?: { video_list?: VideoList } | null
}

type StoryPage = { blocks?: Block[]; image?: { images?: Record<string, PinImage> } | null }

type Pin = {
  error?: string
  images?: Record<string, PinImage>
  videos?: { video_list?: VideoList } | null
  story_pin_data?: { pages?: StoryPage[] } | null
}

/** A video that exists only as an HLS stream. */
type Stream = 'stream'

function pinId(path: string): string | null {
  // /pin/123/ and the slugged /pin/some-title--123/
  return path.match(/\/pin\/(?:[\w-]*--)?(\d+)/)?.[1] ?? null
}

/** The pin from the widgets API, or null when it doesn't know the pin. */
async function getPin(id: string, signal?: AbortSignal): Promise<Pin | null> {
  const response = await fetch(`https://widgets.pinterest.com/v3/pidgets/pins/info/?pin_ids=${id}`, { signal })
  if (response.status === 429) throw new ExtractError(MESSAGES.rateLimited)
  const body = (await response.json().catch(() => null)) as { status?: string; data?: Pin[] | null } | null
  if (!response.ok || !body) throw new Error(`Pinterest answered ${response.status}`)
  const pin = body.data?.[0]
  // Deleted pins and pins on secret boards answer { error: 'Not found' }; some live pins, data: [].
  if (body.status !== 'success' || !pin || pin.error) return null
  return pin
}

/** One page of a story (idea) pin: its video, else its photos, else the page's own picture. */
function pageMedia(page: StoryPage): (RawItem | Stream | null)[] {
  const blocks = page.blocks ?? []
  const videos = blocks.filter((block) => block.video?.video_list).map((block) => videoFrom(block.video?.video_list, null))
  if (videos.length) return videos
  const photos = blocks.flatMap((block) => (block.image?.images ? [block.image.images] : []))
  return (photos.length ? photos : [page.image?.images ?? {}]).map(storyPhoto)
}

function storyPhoto(images: Record<string, PinImage>): RawItem | null {
  const original = images.originals
  if (!original?.url) return null
  return {
    type: 'image',
    url: original.url,
    preview: images['736x']?.url ?? images['474x']?.url ?? original.url,
    width: toNumber(original.width),
    height: toNumber(original.height),
    ext: imageExt(original.url),
  }
}

/** The best MP4 in a video list. Pinterest also lists an HLS stream, which can't be saved as one file. */
function videoFrom(list: VideoList | undefined, preview: string | null): RawItem | Stream | null {
  const videos = Object.entries(list ?? {}).filter(([, video]) => video?.url)
  if (!videos.length) return null
  const mp4s = videos.filter(([, video]) => /\.mp4(?:\?|$)/.test(video?.url ?? ''))
  if (!mp4s.length) return 'stream'

  const [key, best] = mp4s.sort(([a], [b]) => quality(b) - quality(a))[0]
  if (!best?.url) return null
  const [width, height] = fileSize(key, best)
  return { type: 'video', url: best.url, preview: best.thumbnail ?? preview, width, height, ext: 'mp4' }
}

/** V_720P → 720. */
function quality(key: string): number {
  return Number(key.match(/(\d+)P$/i)?.[1] ?? 0)
}

/** The list reports the source's size; a V_720P file is scaled so its short side is 720. */
function fileSize(key: string, video: PinImage): [number | null, number | null] {
  const width = toNumber(video.width)
  const height = toNumber(video.height)
  const target = quality(key)
  if (!width || !height || !target || Math.min(width, height) <= target) return [width, height]
  const scale = target / Math.min(width, height)
  return [Math.round(width * scale), Math.round(height * scale)]
}

/**
 * A plain photo pin. The widgets API names a 564px copy; the original sits
 * under /originals/ with the same path but possibly another extension (a PNG
 * upload stays a PNG), so its exact address is read from the pin page.
 * Without the relay, the 1200px copy is the largest that is sure to exist.
 */
async function photoOf(pin: Pin, id: string, page: RelayedPage | null, signal?: AbortSignal): Promise<RawItem | null> {
  const shown = pin.images?.['564x']?.url
  const path = shown?.match(/^https:\/\/i\.pinimg\.com\/[^/]+\/(.+)\.\w+$/)?.[1]
  if (!shown || !path) return null

  const html = page && pinId(new URL(page.finalUrl).pathname) === id ? page.text : await pinPage(id, signal)
  const original = findOriginal(html, path)
  const url = original?.url ?? `https://i.pinimg.com/1200x/${path}.jpg`
  return {
    type: 'image',
    url,
    preview: shown,
    width: original?.width ?? null,
    height: original?.height ?? null,
    ext: imageExt(url),
  }
}

async function pinPage(id: string, signal?: AbortSignal): Promise<string> {
  if (!RELAY_URL) return ''
  try {
    const page = await fetchPage(`https://www.pinterest.com/pin/${id}/`, signal)
    return page.status === 200 ? page.text : ''
  } catch (error) {
    if (signal?.aborted) throw error
    return ''
  }
}

function findOriginal(html: string, path: string): { url: string; width: number | null; height: number | null } | null {
  const url = html.match(new RegExp(`https://i\\.pinimg\\.com/originals/${path}\\.\\w+`))?.[0]
  if (!url) return null
  // The page's data sometimes gives the size next to the address: {"url":"…","height":…,"width":…}.
  for (const [json] of html.matchAll(new RegExp(`\\{[^{}]*"${url.replace(/[.]/g, '\\.')}"[^{}]*\\}`, 'g'))) {
    try {
      const image = JSON.parse(json) as PinImage
      const width = toNumber(image.width)
      const height = toNumber(image.height)
      if (image.url === url && width && height) return { url, width, height }
    } catch {
      // not JSON; skip
    }
  }
  return { url, width: null, height: null }
}
