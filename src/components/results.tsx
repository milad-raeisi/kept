import { useEffect, useMemo, useRef, useState } from 'react'
import { CircleAlert, Download, LoaderCircle, RotateCcw, Share } from 'lucide-react'
import { cn } from 'cn'
import { Effects } from '@animate-ui/react/primitives/effects/effect'
import { ShimmeringText } from '@animate-ui/react/primitives/texts/shimmering'
import { MediaCard } from '@/components/media-card'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useShare } from '@/hooks/use-share'
import { canShareFiles, forgetFiles, saveAll } from '@/lib/download'
import type { MediaItem } from '@/lib/extract'
import type { Platform } from '@/lib/platforms'

export type PanelState =
  | { status: 'idle' }
  | { status: 'loading' }
  /** autoSave: the link was shared to the app, so download right away. */
  | { status: 'done'; platform: Platform; items: MediaItem[]; autoSave?: boolean }
  | { status: 'error'; message: string }

/** What shows under the link box: progress, an error, or the files. */
export function Results({ state }: { state: PanelState }) {
  switch (state.status) {
    case 'idle':
      return null
    case 'loading':
      return <Loading />
    case 'error':
      return (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-destructive/20 bg-destructive/5 p-4">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-destructive/10 text-destructive">
            <CircleAlert className="size-4" />
          </span>
          <div className="flex flex-col gap-0.5 pt-1 text-sm">
            <p className="font-medium">Couldn't get this post</p>
            <p className="text-pretty text-muted-foreground">{state.message}</p>
          </div>
        </div>
      )
    case 'done':
      return <Gallery platform={state.platform} items={state.items} autoSave={state.autoSave} />
  }
}

function Loading() {
  return (
    <div className="flex flex-col gap-4">
      <ShimmeringText
        text="Looking for photos and videos…"
        className="text-sm font-medium"
        color="var(--muted-foreground)"
        shimmeringColor="var(--foreground)"
      />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((key) => (
          <Skeleton key={key} className={cn('aspect-4/5 rounded-2xl', key === 2 && 'hidden sm:block')} />
        ))}
      </div>
    </div>
  )
}

// Posts whose results were already scrolled to (switching tabs remounts them).
const revealed = new WeakSet<MediaItem[]>()

function summarize(items: MediaItem[]) {
  const count = (type: MediaItem['type'], word: string) => {
    const found = items.filter((item) => item.type === type).length
    return found ? `${found} ${word}${found === 1 ? '' : 's'}` : null
  }
  return [count('video', 'video'), count('image', 'photo'), count('audio', 'sound')].filter(Boolean).join(' · ')
}

/** What to say about the files' quality. */
function qualityNote(platform: Platform, items: MediaItem[]): string {
  const videos = items.filter((item) => item.type === 'video')
  const merged = videos.filter((item) => item.hd && item.audio)
  if (merged.length) {
    // Named by the short side, as in "1080p", whichever way the video is turned.
    const sharpest = Math.max(...merged.map((item) => Math.min(item.hd?.width ?? 0, item.hd?.height ?? 0)))
    const quality = sharpest ? `Videos in up to ${sharpest}p` : 'Videos in the sharpest quality'
    return `${quality}: the platform keeps picture and sound apart, and they're merged here.`
  }
  return (videos.length && VIDEO_QUALITY[platform]) || 'Original quality, straight from the platform.'
}

/** What to say about videos' quality, where it isn't the original. */
const VIDEO_QUALITY: Partial<Record<Platform, string>> = {
  youtube: '360p: the highest quality YouTube offers in one file with sound.',
  facebook: 'Videos in the highest quality Facebook offers in one file with sound.',
  threads: 'Videos in 720p: the highest quality Threads offers in one file with sound.',
  pinterest: 'Videos in 720p: the highest quality Pinterest offers in one file.',
  tiktok: 'Without the watermark, in the best quality that plays on every device.',
}

function Gallery({ platform, items, autoSave }: { platform: Platform; items: MediaItem[]; autoSave?: boolean }) {
  const canShare = useMemo(() => canShareFiles(), [])
  const sharing = useShare(items)
  const [saving, setSaving] = useState(false)
  const autoSaved = useRef(false)

  async function saveEverything() {
    setSaving(true)
    await saveAll(items)
    setSaving(false)
  }

  useEffect(() => {
    if (autoSave && !autoSaved.current) {
      autoSaved.current = true
      void saveEverything()
    }
    // Runs once per shared link; saveEverything only reads `items`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSave])

  // Fetched files are kept for sharing; let them go with the post.
  useEffect(() => () => forgetFiles(items), [items])

  // New results below the fold scroll into view, once per post.
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    const element = section.current
    if (!element || revealed.has(items)) return
    revealed.add(items)
    if (element.getBoundingClientRect().top > window.innerHeight * 0.65) {
      const instant = matchMedia('(prefers-reduced-motion: reduce)').matches
      element.scrollIntoView({ behavior: instant ? 'auto' : 'smooth', block: 'start' })
    }
  }, [items])

  const single = items.length === 1
  const columns = single ? 'grid-cols-1' : items.length === 2 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'

  return (
    <section
      ref={section}
      aria-label="Files in this post"
      className={cn('flex scroll-mt-6 flex-col gap-4', single && 'mx-auto w-full max-w-sm')}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-0.5">
          <p className="text-sm font-medium">{saving ? 'Saving to your device…' : summarize(items)}</p>
          <p className="text-xs text-muted-foreground">{qualityNote(platform, items)}</p>
        </div>
        {items.length > 1 && (
          <div className={cn('grid gap-2 sm:flex', canShare ? 'grid-cols-2' : 'grid-cols-1')}>
            {canShare && (
              <Button
                variant={sharing.status === 'again' ? 'default' : 'outline'}
                className="h-9 rounded-lg px-3.5"
                onClick={sharing.share}
                onPointerEnter={sharing.prepare}
                onFocus={sharing.prepare}
                disabled={sharing.status === 'preparing'}
              >
                {sharing.status === 'preparing' ? (
                  <LoaderCircle className="animate-spin" />
                ) : sharing.status === 'failed' ? (
                  <RotateCcw />
                ) : (
                  <Share />
                )}
                {{ idle: 'Share all', preparing: 'Preparing…', again: 'Tap to share', failed: 'Try again' }[sharing.status]}
              </Button>
            )}
            <Button className="h-9 rounded-lg px-3.5" onClick={saveEverything} disabled={saving}>
              {saving ? <LoaderCircle className="animate-spin" /> : <Download />}
              Save all
            </Button>
          </div>
        )}
      </div>
      <div className={cn('grid gap-3', columns)}>
        <Effects fade blur slide={{ offset: 12 }} holdDelay={60}>
          {items.map((item, index) => (
            <MediaCard key={item.id} item={item} index={index} canShare={canShare} natural={single} />
          ))}
        </Effects>
      </div>
    </section>
  )
}
