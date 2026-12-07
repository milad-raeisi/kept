import { ExtractError } from '@/lib/relay'
import { MESSAGES, toNumber, type Extractor, type RawItem } from './common'

/**
 * Bluesky works straight from the browser. The public AppView
 * (public.api.bsky.app) describes the post, and the author's own server (PDS)
 * hands out the files exactly as they were uploaded, MP4 videos included.
 * Both allow other sites. Bluesky's image CDN does not, so it only supplies
 * the small previews.
 */
export const extractBluesky: Extractor = async (url, signal) => {
  const match = url.pathname.match(/^\/profile\/([^/]+)\/post\/([^/]+)/)
  if (!match) throw new ExtractError('Open the post itself and copy its link (it contains /post/).')
  const [actor, rkey] = [match[1], match[2]].map(safeDecode)

  const post = await getPost(actor, rkey, signal)
  if (post.author?.labels?.some((label) => label.val === '!no-unauthenticated')) {
    throw new ExtractError('This account only shows its posts to people signed in to Bluesky.')
  }
  const did = post.author?.did ?? post.uri?.match(/^at:\/\/(did:[^/]+)/)?.[1]
  const media = collectMedia(post.embed)
  if (!media.length || !did) return []

  const pds = await resolvePds(did, signal)
  const types = blobTypes(post.record?.embed)
  const items = media.flatMap((entry) => toItem(entry, did, pds, types))
  if (!items.length) {
    throw new ExtractError("Bluesky only offers this video as a stream right now, which can't be saved as one file.")
  }
  return items
}

type AspectRatio = { width?: number; height?: number }

type Label = { val?: string }

type EmbedView = {
  $type?: string
  /** app.bsky.embed.images#view */
  images?: EmbedView[]
  /** app.bsky.embed.gallery#view */
  items?: EmbedView[]
  /** app.bsky.embed.recordWithMedia#view */
  media?: EmbedView
  thumb?: string
  fullsize?: string
  /** Video views, and images inside a gallery. */
  thumbnail?: string
  cid?: string
  playlist?: string
  aspectRatio?: AspectRatio
}

type PostView = {
  uri?: string
  author?: { did?: string; labels?: Label[] }
  record?: { embed?: unknown }
  embed?: EmbedView
}

type Media = {
  type: 'image' | 'video'
  cid: string
  preview: string | null
  /** The AppView's own copy, used when the author's server can't be found. */
  cdnUrl: string | null
  aspectRatio?: AspectRatio
}

const APPVIEW = 'https://public.api.bsky.app/xrpc'

async function getPost(actor: string, rkey: string, signal?: AbortSignal): Promise<PostView> {
  const params = new URLSearchParams({
    uri: `at://${actor}/app.bsky.feed.post/${rkey}`,
    depth: '0',
    parentHeight: '0',
  })
  const response = await fetch(`${APPVIEW}/app.bsky.feed.getPostThread?${params}`, { signal })
  const body = (await response.json().catch(() => null)) as
    | { error?: string; thread?: { $type?: string; post?: PostView } }
    | null

  if (response.status === 429) throw new ExtractError(MESSAGES.rateLimited)
  // A missing post, a deleted account and a handle that no longer resolves all answer 400.
  if (response.status === 400 || body?.error === 'NotFound') throw new ExtractError(MESSAGES.notFound)
  if (!response.ok || !body?.thread) throw new Error(`Bluesky answered ${response.status}`)
  if (body.thread.$type !== 'app.bsky.feed.defs#threadViewPost' || !body.thread.post) {
    throw new ExtractError(MESSAGES.notFound)
  }
  return body.thread.post
}

/** The post's own photos and videos, in order. A quoted post's media is not part of it. */
function collectMedia(embed: EmbedView | undefined): Media[] {
  if (!embed) return []
  const kind = embed.$type ?? ''
  if (kind.startsWith('app.bsky.embed.recordWithMedia')) return collectMedia(embed.media)
  if (kind.startsWith('app.bsky.embed.video')) return videoMedia(embed)
  const entries = kind.startsWith('app.bsky.embed.gallery')
    ? (embed.items ?? [])
    : kind.startsWith('app.bsky.embed.images')
      ? (embed.images ?? [])
      : []
  return entries.flatMap((entry) => (entry.playlist || entry.$type?.endsWith('#viewVideo') ? videoMedia(entry) : imageMedia(entry)))
}

function imageMedia(view: EmbedView): Media[] {
  const cid = view.fullsize?.match(/\/(baf[a-z2-7]+)(?:@\w+)?$/)?.[1]
  if (!cid) return []
  return [{
    type: 'image',
    cid,
    preview: view.thumb ?? view.thumbnail ?? view.fullsize ?? null,
    // Without a format suffix the CDN picks one; ask for JPEG so the extension is right.
    cdnUrl: view.fullsize ? `${view.fullsize.replace(/@\w+$/, '')}@jpeg` : null,
    aspectRatio: view.aspectRatio,
  }]
}

function videoMedia(view: EmbedView): Media[] {
  if (!view.cid) return []
  // The CDN only streams videos (HLS), so there is no single file to fall back to.
  return [{ type: 'video', cid: view.cid, preview: view.thumbnail ?? null, cdnUrl: null, aspectRatio: view.aspectRatio }]
}

/** The MIME type of every file the post's record links to, by CID. */
function blobTypes(root: unknown): Map<string, string> {
  const types = new Map<string, string>()
  const stack = [root]
  while (stack.length) {
    const value = stack.pop()
    if (Array.isArray(value)) stack.push(...value)
    else if (value && typeof value === 'object') {
      const blob = value as { $type?: string; ref?: { $link?: string }; mimeType?: string }
      if (blob.$type === 'blob' && blob.ref?.$link && blob.mimeType) types.set(blob.ref.$link, blob.mimeType)
      stack.push(...Object.values(value))
    }
  }
  return types
}

/** The address of the server that stores this account's files, from its DID document. */
async function resolvePds(did: string, signal?: AbortSignal): Promise<string | null> {
  const documentUrl = did.startsWith('did:plc:')
    ? `https://plc.directory/${did}`
    : did.startsWith('did:web:')
      ? `https://${safeDecode(did.slice('did:web:'.length))}/.well-known/did.json`
      : null
  if (!documentUrl) return null

  try {
    const response = await fetch(documentUrl, { signal })
    if (!response.ok) return null
    const document = (await response.json()) as { service?: { id?: string; serviceEndpoint?: unknown }[] }
    const endpoint = document.service?.find((service) => service.id?.endsWith('#atproto_pds'))?.serviceEndpoint
    return typeof endpoint === 'string' && endpoint.startsWith('https://') ? endpoint.replace(/\/+$/, '') : null
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
}

/**
 * Where the files of accounts Bluesky hosts can be asked for: it redirects to
 * the account's own server (as yt-dlp falls back to). Used for a video when
 * that server can't be found; a photo has the image CDN instead.
 */
const BLUESKY_HOST = 'https://bsky.social'

function toItem(media: Media, did: string, pds: string | null, types: Map<string, string>): RawItem[] {
  const mimeType = types.get(media.cid)
  const server = pds ?? (media.type === 'video' ? BLUESKY_HOST : null)
  const url = server
    ? `${server}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid: media.cid })}`
    : media.cdnUrl
  if (!url) return []
  return [{
    type: media.type,
    url,
    preview: media.preview,
    width: toNumber(media.aspectRatio?.width),
    height: toNumber(media.aspectRatio?.height),
    ext: server ? extFor(mimeType, media.type) : 'jpg',
  }]
}

const EXTS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
}

function extFor(mimeType: string | undefined, type: Media['type']): string {
  return (mimeType && EXTS[mimeType]) || (type === 'video' ? 'mp4' : 'jpg')
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}
