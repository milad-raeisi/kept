/**
 * The Cloudflare Worker in worker/ that reads pages and files for us from the
 * sites that don't let other sites read them. Its address is baked in at build time.
 */

export const RELAY_URL: string | null = import.meta.env.VITE_RELAY_URL?.replace(/\/+$/, '') || null

/** An error whose message is meant for the user. */
export class ExtractError extends Error {}

export type RelayedPage = { status: number; finalUrl: string; text: string }

export async function fetchPage(url: string, signal?: AbortSignal): Promise<RelayedPage> {
  if (!RELAY_URL) {
    throw new ExtractError(
      'Links from this site need the relay, which is not set up yet. X, YouTube and Bluesky links work without it.',
    )
  }
  let response: Response
  try {
    response = await fetch(`${RELAY_URL}/page?url=${encodeURIComponent(url)}`, { signal })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ExtractError('Could not reach the relay. Check your connection and try again.')
  }
  return {
    status: response.status,
    finalUrl: response.headers.get('X-Final-Url') ?? url,
    text: await response.text(),
  }
}

/** The file streamed through the relay; with a filename, as a download. */
export function relayMediaUrl(url: string, filename?: string): string | null {
  if (!RELAY_URL) return null
  const params = new URLSearchParams({ url })
  if (filename) params.set('filename', filename)
  return `${RELAY_URL}/media?${params}`
}

/** A found file streamed through the relay, by its relay path if it has one. */
export function relayFileUrl(file: { url: string; relayPath?: string }, filename?: string): string | null {
  if (!file.relayPath) return relayMediaUrl(file.url, filename)
  if (!RELAY_URL) return null
  const url = new URL(`${RELAY_URL}${file.relayPath}`)
  if (filename) url.searchParams.set('filename', filename)
  return url.href
}
