/**
 * Links sent to the app from elsewhere, read from the page's address:
 *
 *  - Share target (manifest "share_target"): sharing a post to the installed
 *    app opens ./?title=…&text=…&url=…  Apps often put the link inside "text".
 *  - Protocol handler (manifest "protocol_handlers"): a link such as
 *    web+kept:https://x.com/user/status/123 opens ./?link=web+kept:…
 *    (web+videodl: is the scheme from before the app was renamed.)
 *  - The iPhone Shortcut in the share sheet opens ./?link=<whatever was
 *    shared>, URL-encoded: a link, or text with a link somewhere in it. A
 *    hand-made one may leave it unencoded, with the post link's own "?…&…"
 *    after "link=", so everything after "link=" is read.
 *
 * Returns null when nothing was sent, and { link: null } when something was
 * sent but had no link in it.
 */
export function takeIncomingLink(): { link: string | null } | null {
  const { search } = window.location
  const params = new URLSearchParams(search)
  // Everything after "link=", which URLSearchParams would cut at the first "&".
  const rawLink = search.match(/[?&]link=(.*)$/)?.[1]
  const values = [rawLink ? safeDecode(rawLink) : null, ...['link', 'url', 'text', 'title'].map((name) => params.get(name))]
  if (!values.some(Boolean)) return null

  // Clear the address so a reload doesn't fetch the post again.
  window.history.replaceState(null, '', window.location.pathname)

  for (const value of values) {
    const link = value && findLink(value)
    if (link) return { link }
  }
  return { link: null }
}

function findLink(value: string): string | null {
  let text = value.trim().replace(/^web\+(?:kept|videodl):(\/\/)?/i, '')
  if (/^https?%3A/i.test(text)) {
    try {
      text = decodeURIComponent(text)
    } catch {
      // keep as is
    }
  }
  // "web+kept://x.com/…" without a scheme
  if (/^[\w-]+(\.[\w-]+)+\//.test(text)) text = `https://${text}`
  return text.match(/https?:\/\/[^\s<>"']+/i)?.[0] ?? null
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}
