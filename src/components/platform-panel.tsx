import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from 'react'
import { ArrowRight, CircleAlert, ClipboardPaste, Download, LoaderCircle, X } from 'lucide-react'
import { Effects } from '@animate-ui/react/primitives/effects/effect'
import { ShimmeringText } from '@animate-ui/react/primitives/texts/shimmering'
import { MediaCard } from '@/components/media-card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { saveAll } from '@/lib/download'
import type { MediaItem } from '@/lib/extract'
import { PLATFORMS, detectPlatform, type Platform } from '@/lib/platforms'

export type PanelState =
  | { status: 'idle' }
  | { status: 'loading' }
  /** autoSave: the link was shared to the app, so download right away. */
  | { status: 'done'; items: MediaItem[]; autoSave?: boolean }
  | { status: 'error'; message: string }

type PlatformPanelProps = {
  platform: Platform
  url: string
  state: PanelState
  onUrlChange: (url: string) => void
  onSubmit: (url: string) => void
}

export function PlatformPanel({ platform, url, state, onUrlChange, onSubmit }: PlatformPanelProps) {
  const info = PLATFORMS[platform]
  const busy = state.status === 'loading'

  function submit(event: FormEvent) {
    event.preventDefault()
    if (url.trim() && !busy) onSubmit(url)
  }

  // Pasting a link into the empty box fetches it right away.
  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData('text').trim()
    if (!url.trim() && detectPlatform(text)) {
      event.preventDefault()
      onUrlChange(text)
      onSubmit(text)
    }
  }

  async function pasteFromClipboard() {
    try {
      const text = (await navigator.clipboard.readText()).trim()
      if (!text) return
      onUrlChange(text)
      if (detectPlatform(text)) onSubmit(text)
    } catch {
      // Clipboard access denied: the user can still paste with the keyboard.
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={submit} className="flex flex-col gap-2">
        <div className="relative w-full">
          <Input
            name="url"
            value={url}
            onChange={(event) => onUrlChange(event.target.value)}
            onPaste={handlePaste}
            placeholder={info.placeholder}
            aria-label={`${info.label} link`}
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            className="h-11 pr-10 placeholder:opacity-45"
          />
          <div className="absolute inset-y-0 right-1 flex items-center">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  onClick={url ? () => onUrlChange('') : pasteFromClipboard}
                  aria-label={url ? 'Clear' : 'Paste from clipboard'}
                >
                  {url ? <X /> : <ClipboardPaste />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{url ? 'Clear' : 'Paste'}</TooltipContent>
            </Tooltip>
          </div>
        </div>
        <Button type="submit" size="lg" className="h-10 w-full px-5 sm:w-auto sm:self-end" disabled={busy || !url.trim()}>
          {busy ? <LoaderCircle className="animate-spin" /> : <ArrowRight />}
          Fetch
        </Button>
      </form>

      <Results platform={platform} state={state} />
    </div>
  )
}

function Results({ platform, state }: { platform: Platform; state: PanelState }) {
  switch (state.status) {
    case 'idle':
      return (
        <p className="rounded-xl border border-dashed py-14 text-center text-sm text-muted-foreground">
          {PLATFORMS[platform].hint}
        </p>
      )
    case 'loading':
      return (
        <div className="flex flex-col gap-4">
          <ShimmeringText
            text="Looking for photos and videos…"
            className="text-sm"
            color="var(--muted-foreground)"
            shimmeringColor="var(--foreground)"
          />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((key) => (
              <Skeleton key={key} className="aspect-square rounded-xl" />
            ))}
          </div>
        </div>
      )
    case 'error':
      return (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <span>{state.message}</span>
        </div>
      )
    case 'done':
      return <Gallery items={state.items} autoSave={state.autoSave} />
  }
}

function summarize(items: MediaItem[]) {
  const videos = items.filter((item) => item.type === 'video').length
  const photos = items.length - videos
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`
  return [videos && plural(videos, 'video'), photos && plural(photos, 'photo')]
    .filter(Boolean)
    .join(' · ')
}

function Gallery({ items, autoSave }: { items: MediaItem[]; autoSave?: boolean }) {
  const [saving, setSaving] = useState(false)
  const autoSaved = useRef(false)

  async function downloadAll() {
    setSaving(true)
    await saveAll(items)
    setSaving(false)
  }

  useEffect(() => {
    if (autoSave && !autoSaved.current) {
      autoSaved.current = true
      void downloadAll()
    }
    // Runs once per shared link; downloadAll only reads `items`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSave])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">
          {saving ? 'Saving to your device…' : summarize(items)}
        </span>
        {items.length > 1 && (
          <Button size="sm" variant="outline" onClick={downloadAll} disabled={saving}>
            {saving ? <LoaderCircle className="animate-spin" /> : <Download />}
            Download all
          </Button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Effects fade blur slide={{ offset: 12 }} holdDelay={60}>
          {items.map((item, index) => (
            <MediaCard key={item.id} item={item} index={index} />
          ))}
        </Effects>
      </div>
    </div>
  )
}
