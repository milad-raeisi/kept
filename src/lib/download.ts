import type { MediaItem } from './extract'
import { relayMediaUrl } from './relay'

/**
 * Saves one file to the device.
 *
 * The platforms' CDNs allow other sites to read their files, so the file is
 * fetched here and saved under a clean name. If that fails, the relay serves
 * it as a download; without a relay, it opens in a new tab.
 */
export async function saveItem(item: MediaItem): Promise<void> {
  try {
    const response = await fetch(item.url, { referrerPolicy: 'no-referrer' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const href = URL.createObjectURL(await response.blob())
    clickLink(href, item.filename)
    setTimeout(() => URL.revokeObjectURL(href), 60_000)
  } catch {
    const viaRelay = relayMediaUrl(item.url, item.filename)
    if (viaRelay) clickLink(viaRelay, item.filename)
    else window.open(item.url, '_blank', 'noopener,noreferrer')
  }
}

/** Saves files one after another; browsers drop downloads started together. */
export async function saveAll(items: MediaItem[]): Promise<void> {
  for (const item of items) await saveItem(item)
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
