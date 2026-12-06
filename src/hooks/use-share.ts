import { useEffect, useRef, useState } from 'react'
import { loadFile, saveAll, shareItems } from '@/lib/download'
import type { MediaItem } from '@/lib/extract'

/**
 * - idle: ready
 * - preparing: fetching the files before the share sheet opens
 * - again: the files took a while and the browser wants another tap
 * - failed: the files couldn't be fetched
 */
export type ShareStatus = 'idle' | 'preparing' | 'again' | 'failed'

/** Shares files through the system share sheet (Web Share API). */
export function useShare(items: MediaItem[]) {
  const [status, setStatus] = useState<ShareStatus>('idle')
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(reset.current), [])

  async function share() {
    if (status === 'preparing') return
    clearTimeout(reset.current)
    setStatus('preparing')
    try {
      const outcome = await shareItems(items)
      if (outcome === 'again') return setStatus('again')
      // A browser that can share photos but not, say, this video: save it.
      if (outcome === 'unsupported') await saveAll(items)
      setStatus('idle')
    } catch {
      setStatus('failed')
      reset.current = setTimeout(() => setStatus('idle'), 2500)
    }
  }

  /** Starts fetching early (on hover or focus), so the share sheet opens sooner. */
  function prepare() {
    for (const item of items) loadFile(item).catch(() => {})
  }

  return { status, share, prepare }
}
