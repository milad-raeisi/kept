import type { MediaItem } from './extract'
import { relayFileUrl } from './relay'

const MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  heic: 'image/heic',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
}

// Files already fetched, so sharing or saving again is instant.
const files = new Map<string, Promise<File>>()

/**
 * The file itself, under its clean name. Most platforms' CDNs let other sites
 * read their files; when one doesn't, the relay fetches it.
 */
export function loadFile(item: MediaItem): Promise<File> {
  let file = files.get(item.id)
  if (!file) {
    file = fetchFile(item)
    files.set(item.id, file)
    file.catch(() => files.delete(item.id))
  }
  return file
}

/** Lets go of fetched files, when their post is no longer shown. */
export function forgetFiles(items: MediaItem[]) {
  for (const item of items) files.delete(item.id)
}

async function fetchFile(item: MediaItem): Promise<File> {
  const type = MIME_TYPES[item.ext] ?? (item.type === 'video' ? 'video/mp4' : 'image/jpeg')
  // A file with a relay path can't be read here, so don't try.
  const sources = [item.relayPath ? null : item.url, relayFileUrl(item)].filter((source): source is string =>
    Boolean(source),
  )
  let failure: unknown = new Error('No source for this file.')
  for (const source of sources) {
    try {
      const response = await fetch(source, { referrerPolicy: 'no-referrer' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return new File([await response.blob()], item.filename, { type })
    } catch (error) {
      failure = error
    }
  }
  throw failure
}

/**
 * Saves one file to the device. If it can't be fetched here, the relay
 * serves it as a download; failing that, it opens in a new tab, where the
 * platform either downloads it or plays it with its own save option.
 */
export async function saveItem(item: MediaItem): Promise<void> {
  try {
    const href = URL.createObjectURL(await loadFile(item))
    clickLink(href, item.filename)
    setTimeout(() => URL.revokeObjectURL(href), 60_000)
  } catch {
    // Let the browser download it from the relay itself. A file with a relay
    // path already failed that way above, unless its own link is no use
    // anywhere else (TikTok's), in which case this is a second try.
    const viaRelay = !item.relayPath || item.relayOnly ? relayFileUrl(item, item.filename) : null
    if (viaRelay) clickLink(viaRelay, item.filename)
    else window.open(item.url, '_blank', 'noopener,noreferrer')
  }
}

/** Saves files one after another; browsers drop downloads started together. */
export async function saveAll(items: MediaItem[]): Promise<void> {
  for (const item of items) await saveItem(item)
}

/** Whether this browser can hand files to other apps (the system share sheet). */
export function canShareFiles(): boolean {
  if (typeof navigator.canShare !== 'function') return false
  try {
    return navigator.canShare({ files: [new File([''], 'photo.jpg', { type: 'image/jpeg' })] })
  } catch {
    return false
  }
}

/**
 * - shared: the share sheet opened and the user picked an app
 * - cancelled: the user closed the share sheet
 * - again: fetching took too long and the browser wants a fresh tap; the
 *   files are ready now, so the next tap shares at once
 * - unsupported: this browser can't share these files
 */
export type ShareOutcome = 'shared' | 'cancelled' | 'again' | 'unsupported'

/** Opens the system share sheet with the files themselves, not links to them. */
export async function shareItems(items: MediaItem[]): Promise<ShareOutcome> {
  const shared = await Promise.all(items.map(loadFile))
  if (!navigator.canShare?.({ files: shared })) return 'unsupported'
  try {
    await navigator.share({ files: shared })
    return 'shared'
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
    if (error instanceof DOMException && error.name === 'NotAllowedError') return 'again'
    throw error
  }
}

function clickLink(href: string, filename: string) {
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
}
