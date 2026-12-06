import type { Platform } from './platforms'

export type MediaItem = {
  id: string
  type: 'image' | 'video'
  ext: string
  width: number | null
  height: number | null
  filename: string
  /** Streams the file through our server. */
  src: string
  /** A lighter image for the card (photo or video cover), if there is one. */
  preview: string | null
}

export type ExtractResult = {
  platform: Platform
  items: MediaItem[]
}

export async function extractMedia(url: string, signal?: AbortSignal): Promise<ExtractResult> {
  let response: Response
  try {
    response = await fetch('/api/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error('Cannot reach the server. Is `npm run dev` running?')
  }

  const body = (await response.json().catch(() => null)) as
    | (ExtractResult & { error?: string })
    | null
  if (!response.ok || !body) {
    throw new Error(body?.error ?? `The server answered with HTTP ${response.status}.`)
  }
  return body
}

export function downloadHref(item: MediaItem) {
  return `${item.src}?dl=1`
}

/** Starts a browser download of one file. */
export function saveFile(item: MediaItem) {
  const link = document.createElement('a')
  link.href = downloadHref(item)
  link.download = item.filename
  document.body.append(link)
  link.click()
  link.remove()
}
