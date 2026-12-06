import { Download, Film, ImageIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { downloadHref, type MediaItem } from '@/lib/api'

export function MediaCard({ item, index }: { item: MediaItem; index: number }) {
  const isVideo = item.type === 'video'
  const size = item.width && item.height ? `${item.width}×${item.height}` : null

  return (
    <figure className="overflow-hidden rounded-xl border bg-card">
      <div className="aspect-square bg-muted">
        {isVideo ? (
          <video
            src={item.src}
            poster={item.preview ?? undefined}
            controls
            preload="metadata"
            playsInline
            className="size-full object-cover"
          />
        ) : (
          <img
            src={item.preview ?? item.src}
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
            <Button asChild size="icon-sm" variant="ghost">
              <a href={downloadHref(item)} download={item.filename} aria-label={`Download ${item.filename}`}>
                <Download />
              </a>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Download</TooltipContent>
        </Tooltip>
      </figcaption>
    </figure>
  )
}
