import { useState } from 'react'
import { Download, Film, ImageIcon, LoaderCircle } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { saveItem } from '@/lib/download'
import type { MediaItem } from '@/lib/extract'
import { relayMediaUrl } from '@/lib/relay'

export function MediaCard({ item, index }: { item: MediaItem; index: number }) {
  const isVideo = item.type === 'video'
  const size = item.width && item.height ? `${item.width}×${item.height}` : null
  const [saving, setSaving] = useState(false)
  // If the CDN refuses to show the file here, show it through the relay.
  const [src, setSrc] = useState(isVideo ? item.url : (item.preview ?? item.url))
  const fallback = relayMediaUrl(isVideo ? item.url : (item.preview ?? item.url))
  const useFallback = () => {
    if (fallback && src !== fallback) setSrc(fallback)
  }

  async function save() {
    setSaving(true)
    await saveItem(item)
    setSaving(false)
  }

  return (
    <figure className="overflow-hidden rounded-xl border bg-card">
      <div className="aspect-square bg-muted">
        {isVideo ? (
          <video
            src={src}
            poster={item.preview ?? undefined}
            onError={useFallback}
            controls
            preload="metadata"
            playsInline
            className="size-full object-cover"
          />
        ) : (
          <img
            src={src}
            onError={useFallback}
            alt={`Photo ${index + 1}`}
            loading="lazy"
            className="size-full object-cover"
          />
        )}
      </div>
      <figcaption className="flex items-center justify-between gap-2 p-2">
        <Badge variant="secondary" className="min-w-0">
          {isVideo ? <Film /> : <ImageIcon />}
          <span className="truncate">
            {isVideo ? 'Video' : 'Photo'}
            {size && <span className="text-muted-foreground"> · {size}</span>}
          </span>
        </Badge>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={save}
              disabled={saving}
              aria-label={`Download ${item.filename}`}
            >
              {saving ? <LoaderCircle className="animate-spin" /> : <Download />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>Download</TooltipContent>
        </Tooltip>
      </figcaption>
    </figure>
  )
}
