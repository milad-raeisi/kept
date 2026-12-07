import type { MediaItem } from './extract'
import type { Stream } from './extractors/common'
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
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
}

const DEFAULT_TYPES: Record<MediaItem['type'], string> = { image: 'image/jpeg', video: 'video/mp4', audio: 'audio/mp4' }

// Files already fetched, so sharing or saving again is instant.
const files = new Map<string, Promise<File>>()

function cached(key: string, make: () => Promise<File>): Promise<File> {
  let file = files.get(key)
  if (!file) {
    file = make()
    files.set(key, file)
    file.catch(() => files.delete(key))
  }
  return file
}

const soundKey = (item: MediaItem) => `${item.id}:sound`

/**
 * The file itself, under its clean name. Most platforms' CDNs let other sites
 * read their files; when one doesn't, the relay fetches it. A video offered
 * in a sharper quality as separate picture and sound files comes back as
 * both merged into one MP4.
 */
export function loadFile(item: MediaItem): Promise<File> {
  return cached(item.id, () => fetchFile(item))
}

/** A video's sound alone, as an M4A file (yt-dlp's --extract-audio). */
export function loadSound(item: MediaItem): Promise<File> {
  return cached(soundKey(item), () => fetchSound(item))
}

/** Lets go of fetched files, when their post is no longer shown. */
export function forgetFiles(items: MediaItem[]) {
  for (const item of items) {
    files.delete(item.id)
    files.delete(soundKey(item))
  }
}

async function fetchFile(item: MediaItem): Promise<File> {
  const progress = trackProgress(item.id)
  try {
    if (item.hd && item.audio) {
      try {
        const [video, audio] = await Promise.all([
          fetchStream(item.hd, progress.part()),
          fetchStream(item.audio, progress.part()),
        ])
        const { mergeStreams } = await import('./remux')
        return await mergeStreams(video, audio, item.filename)
      } catch (error) {
        // The single file with sound is still there; a lower quality beats none.
        console.warn('Could not merge the sharper video; saving the single file instead.', error)
        progress.reset()
      }
    }
    const blob = await fetchStream(item, progress.part())
    return new File([blob], item.filename, { type: MIME_TYPES[item.ext] ?? DEFAULT_TYPES[item.type] })
  } finally {
    progress.finish()
  }
}

async function fetchSound(item: MediaItem): Promise<File> {
  const filename = item.filename.replace(/\.\w+$/, '.m4a')
  const { extractAudio } = await import('./remux')
  if (item.audio) {
    const progress = trackProgress(soundKey(item))
    try {
      // Rewrapped too: DASH sound files are fragments that not every player opens.
      return await extractAudio(await fetchStream(item.audio, progress.part()), filename)
    } catch (error) {
      console.warn("Could not save the separate sound file; taking the video's sound instead.", error)
    } finally {
      progress.finish()
    }
  }
  return extractAudio(await loadFile(item), filename)
}

/** An HTTP answer that isn't 2xx. */
class HttpError extends Error {
  readonly status: number

  constructor(status: number) {
    super(`HTTP ${status}`)
    this.status = status
  }
}

/** Network trouble or the server's own, which often passes; not a refusal (4xx). */
function isTransient(error: unknown): boolean {
  if (error instanceof HttpError) return error.status >= 500 || error.status === 408
  return error instanceof TypeError
}

const RETRIES = 2

/**
 * One file's bytes: straight from the platform when it allows other sites,
 * otherwise through the relay. Like yt-dlp's --retries, a relay request that
 * fails on the way (a dropped connection, a 5xx) is tried again. A direct one
 * isn't, since its failure is usually the platform refusing other sites,
 * which the relay gets around.
 */
async function fetchStream(stream: Stream, part: ProgressPart): Promise<Blob> {
  // A file with a relay path can't be read here, so don't try.
  const sources = [stream.relayPath ? null : stream.url, relayFileUrl(stream)].filter((source): source is string =>
    Boolean(source),
  )
  let failure: unknown = new Error('No source for this file.')
  for (const [index, source] of sources.entries()) {
    const last = index === sources.length - 1
    for (let attempt = 0; attempt <= (last ? RETRIES : 0); attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
      try {
        const response = await fetch(source, { referrerPolicy: 'no-referrer' })
        if (!response.ok) throw new HttpError(response.status)
        return await readBody(response, part)
      } catch (error) {
        failure = error
        if (!isTransient(error)) break
      }
    }
  }
  throw failure
}

/** The response's body, counting bytes as they arrive. */
async function readBody(response: Response, part: ProgressPart): Promise<Blob> {
  const length = Number(response.headers.get('Content-Length'))
  part.start(Number.isFinite(length) && length > 0 ? length : null)
  if (!response.body) return response.blob()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    part.add(value.byteLength)
  }
  return new Blob(chunks, { type: response.headers.get('Content-Type') ?? '' })
}

/** How much of a file has arrived. `total` is null when the server didn't say. */
export type Progress = { loaded: number; total: number | null }

const progressByKey = new Map<string, Progress>()
const listeners = new Set<() => void>()

/** For useSyncExternalStore. */
export function subscribeProgress(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The download in progress for an item (its id, or loadSound's `<id>:sound`), if any. */
export function progressOf(key: string): Progress | undefined {
  return progressByKey.get(key)
}

/** Progress for `item.id` or `${item.id}:sound` (what saving the sound shows). */
export function progressKey(item: MediaItem, sound = false): string {
  return sound ? soundKey(item) : item.id
}

type ProgressPart = { start: (total: number | null) => void; add: (bytes: number) => void }

/** Sums the progress of a download's parts (a merge fetches two files) and announces it. */
function trackProgress(key: string) {
  let parts: { loaded: number; total: number | null }[] = []
  let shown = ''
  const publish = () => {
    const loaded = parts.reduce((sum, part) => sum + part.loaded, 0)
    const total = parts.every((part) => part.total !== null)
      ? parts.reduce((sum, part) => sum + (part.total ?? 0), 0)
      : null
    // Only when the whole percent (or, without a total, the megabyte) changes.
    const label = total ? String(Math.floor((loaded / total) * 100)) : `${Math.floor(loaded / 1e6)}MB`
    if (label === shown) return
    shown = label
    progressByKey.set(key, { loaded, total })
    for (const listener of listeners) listener()
  }
  return {
    part(): ProgressPart {
      const part = { loaded: 0, total: null as number | null }
      parts.push(part)
      return {
        start(total) {
          part.loaded = 0
          part.total = total
          publish()
        },
        add(bytes) {
          part.loaded += bytes
          publish()
        },
      }
    },
    reset() {
      parts = []
      shown = ''
    },
    finish() {
      if (!progressByKey.delete(key)) return
      for (const listener of listeners) listener()
    },
  }
}

/**
 * Saves one file to the device. If it can't be fetched here, the relay
 * serves it as a download; failing that, it opens in a new tab, where the
 * platform either downloads it or plays it with its own save option.
 */
export async function saveItem(item: MediaItem): Promise<void> {
  try {
    saveFile(await loadFile(item))
  } catch {
    // Let the browser download it from the relay itself. A file with a relay
    // path already failed that way above, unless its own link is no use
    // anywhere else (TikTok's), in which case this is a second try.
    const viaRelay = !item.relayPath || item.relayOnly ? relayFileUrl(item, item.filename) : null
    if (viaRelay) clickLink(viaRelay, item.filename)
    else window.open(item.url, '_blank', 'noopener,noreferrer')
  }
}

/**
 * - saved: the M4A was handed to the browser to save
 * - silent: the video has no sound
 * - failed: the file couldn't be fetched or read
 */
export type SoundOutcome = 'saved' | 'silent' | 'failed'

/** Saves a video's sound as an M4A file. */
export async function saveSound(item: MediaItem): Promise<SoundOutcome> {
  try {
    saveFile(await loadSound(item))
    return 'saved'
  } catch (error) {
    // Compared by name: importing NoSoundError would pull the media library into the main bundle.
    if (error instanceof Error && error.name === 'NoSoundError') return 'silent'
    console.error(error)
    return 'failed'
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

function saveFile(file: File) {
  const href = URL.createObjectURL(file)
  clickLink(href, file.name)
  setTimeout(() => URL.revokeObjectURL(href), 60_000)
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
