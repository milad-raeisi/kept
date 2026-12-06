import { useState } from 'react'
import { Download, Film, ImageIcon, LoaderCircle, RotateCcw, Share } from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { useShare } from '@/hooks/use-share'
import { saveItem } from '@/lib/download'
import type { MediaItem } from '@/lib/extract'
import { relayFileUrl, relayMediaUrl } from '@/lib/relay'

type MediaCardProps = {
  item: MediaItem
  index: number
  /** Whether this browser can share files (hides the Share button if not). */
  canShare: boolean
  /** Show the file at its own shape instead of the grid's 4:5 crop. */
  natural?: boolean
}

export function MediaCard({ item, index, canShare, natural = false }: MediaCardProps) {
  const isVideo = item.type === 'video'
  const ratio = natural && item.width && item.height ? clamp(item.width / item.height, 9 / 16, 16 / 9) : null
  const kind = isVideo ? 'Video' : 'Photo'
  const details = [item.width && item.height ? `${item.width}×${item.height}` : null, item.ext.toUpperCase()]
  const [saving, setSaving] = useState(false)
  const sharing = useShare([item])

  // If the CDN refuses to show the file here, show it through the relay.
  // Some never show outside their platform, so go to the relay straight away.
  const fallback = isVideo ? relayFileUrl(item) : relayMediaUrl(item.preview ?? item.url)
  const [src, setSrc] = useState(isVideo ? ((item.relayOnly && fallback) || item.url) : (item.preview ?? item.url))
  const useFallback = () => {
    if (fallback && src !== fallback) setSrc(fallback)
  }

  async function save() {
    setSaving(true)
    await saveItem(item)
    setSaving(false)
  }

  const shareLabel = { idle: 'Share', preparing: 'Share', again: 'Tap to share', failed: 'Try again' }[sharing.status]

  return (
    <figure className="@container flex flex-col overflow-hidden rounded-2xl border bg-card shadow-xs transition-shadow hover:shadow-md">
      <div className={cn('relative bg-muted', !ratio && 'aspect-4/5')} style={ratio ? { aspectRatio: ratio } : undefined}>
        {isVideo ? (
          <video
            src={src}
            poster={item.preview ?? undefined}
            onError={useFallback}
            controls
            preload="metadata"
            playsInline
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <img
            src={src}
            onError={useFallback}
            alt={`Photo ${index + 1}`}
            loading="lazy"
            className="absolute inset-0 size-full object-cover"
          />
        )}
        <span className="pointer-events-none absolute top-2.5 left-2.5 inline-flex items-center gap-1 rounded-full bg-background/80 px-2 py-1 text-[11px] leading-none font-medium shadow-xs backdrop-blur-md">
          {isVideo ? <Film className="size-3" /> : <ImageIcon className="size-3" />}
          {kind}
        </span>
      </div>

      <figcaption className="flex flex-col gap-2.5 p-2.5">
        <div className="flex items-center justify-between gap-2 px-1 font-mono text-[11px] text-muted-foreground tabular-nums">
          <span>{String(index + 1).padStart(2, '0')}</span>
          <span className="truncate">{details.filter(Boolean).join(' · ')}</span>
        </div>
        <div className={cn('grid gap-1.5', canShare && 'grid-cols-2')}>
          {canShare && (
            <Button
              variant={sharing.status === 'again' ? 'default' : 'secondary'}
              className="h-9 rounded-lg"
              onClick={sharing.share}
              onPointerEnter={sharing.prepare}
              onFocus={sharing.prepare}
              disabled={sharing.status === 'preparing'}
              aria-label={`${shareLabel}: ${item.filename}`}
              title={shareLabel}
            >
              {sharing.status === 'preparing' ? (
                <LoaderCircle className="animate-spin" />
              ) : sharing.status === 'failed' ? (
                <RotateCcw />
              ) : (
                <Share />
              )}
              <span className="hidden @[12rem]:inline">{shareLabel}</span>
            </Button>
          )}
          <Button
            variant="secondary"
            className="h-9 rounded-lg"
            onClick={save}
            disabled={saving}
            aria-label={`Save ${item.filename}`}
            title="Save to device"
          >
            {saving ? <LoaderCircle className="animate-spin" /> : <Download />}
            <span className={cn(canShare && 'hidden @[12rem]:inline')}>Save</span>
          </Button>
        </div>
      </figcaption>
    </figure>
  )
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
