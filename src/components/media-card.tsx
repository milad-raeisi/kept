import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AudioLines, Download, Film, ImageIcon, LoaderCircle, Music, RotateCcw, Share, VolumeX } from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { useShare } from '@/hooks/use-share'
import { progressKey, progressOf, saveItem, saveSound, subscribeProgress, type SoundOutcome } from '@/lib/download'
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

const KINDS = {
  image: { label: 'Photo', Icon: ImageIcon },
  video: { label: 'Video', Icon: Film },
  audio: { label: 'Sound', Icon: AudioLines },
}

export function MediaCard({ item, index, canShare, natural = false }: MediaCardProps) {
  const isVideo = item.type === 'video'
  const isAudio = item.type === 'audio'
  // What saving gives: the merged sharper file, when there is one.
  const size = item.hd?.width && item.hd.height ? item.hd : item
  const ratio = natural && !isAudio && size.width && size.height ? clamp(size.width / size.height, 9 / 16, 16 / 9) : null
  const { label: kind, Icon: KindIcon } = KINDS[item.type]
  const details = [size.width && size.height ? `${size.width}×${size.height}` : null, item.ext.toUpperCase()]
  const [saving, setSaving] = useState(false)
  const sharing = useShare([item])
  const percent = usePercent(progressKey(item))

  // If the CDN refuses to show the file here, show it through the relay.
  // Some never show outside their platform, so go to the relay straight away.
  const playable = isVideo || isAudio
  const fallback = playable ? relayFileUrl(item) : relayMediaUrl(item.preview ?? item.url)
  const [src, setSrc] = useState(playable ? ((item.relayOnly && fallback) || item.url) : (item.preview ?? item.url))
  const useFallback = () => {
    if (fallback && src !== fallback) setSrc(fallback)
  }

  async function save() {
    setSaving(true)
    await saveItem(item)
    setSaving(false)
  }

  const shareLabel = { idle: 'Share', preparing: 'Share', again: 'Tap to share', failed: 'Try again' }[sharing.status]
  // Buttons show their words only where the card is wide enough for all of them.
  const columns = 1 + Number(canShare) + Number(isVideo)
  const word = columns === 3 ? 'hidden @[18rem]:inline' : columns === 2 ? 'hidden @[12rem]:inline' : ''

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
        ) : isAudio ? (
          <>
            {item.preview ? (
              <img src={item.preview} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" />
            ) : (
              <div className="absolute inset-0 grid place-items-center text-muted-foreground">
                <Music className="size-10" />
              </div>
            )}
            <audio
              src={src}
              onError={useFallback}
              controls
              preload="none"
              className="absolute inset-x-2 bottom-2 w-[calc(100%-1rem)]"
            />
          </>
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
          <KindIcon className="size-3" />
          {kind}
        </span>
      </div>

      <figcaption className="flex flex-col gap-2.5 p-2.5">
        <div className="flex items-center justify-between gap-2 px-1 font-mono text-[11px] text-muted-foreground tabular-nums">
          <span>{String(index + 1).padStart(2, '0')}</span>
          <span className="truncate">{details.filter(Boolean).join(' · ')}</span>
        </div>
        <div className={cn('grid gap-1.5', { 1: '', 2: 'grid-cols-2', 3: 'grid-cols-3' }[columns])}>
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
              <WithProgress busy={sharing.status === 'preparing'} percent={percent}>
                {sharing.status === 'failed' ? <RotateCcw /> : <Share />}
                <span className={word}>{shareLabel}</span>
              </WithProgress>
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
            <WithProgress busy={saving} percent={percent}>
              <Download />
              <span className={word}>Save</span>
            </WithProgress>
          </Button>
          {isVideo && <SoundButton item={item} word={word} />}
        </div>
      </figcaption>
    </figure>
  )
}

/** Saves the video's sound as an M4A file. */
function SoundButton({ item, word }: { item: MediaItem; word: string }) {
  const [status, setStatus] = useState<'idle' | 'saving' | Exclude<SoundOutcome, 'saved'>>('idle')
  const percent = usePercent(progressKey(item, true))
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(reset.current), [])

  async function save() {
    clearTimeout(reset.current)
    setStatus('saving')
    const outcome = await saveSound(item)
    if (outcome === 'saved') return setStatus('idle')
    setStatus(outcome)
    reset.current = setTimeout(() => setStatus('idle'), 2500)
  }

  const label = { idle: 'Sound', saving: 'Sound', silent: 'No sound', failed: 'Try again' }[status]
  const title = {
    idle: 'Save the sound (M4A)',
    saving: 'Saving the sound…',
    silent: 'This video has no sound',
    failed: "Couldn't save the sound. Tap to try again.",
  }[status]

  return (
    <Button
      variant="secondary"
      className="h-9 rounded-lg"
      onClick={save}
      disabled={status === 'saving'}
      aria-label={`${title} ${item.filename.replace(/\.\w+$/, '.m4a')}`}
      title={title}
    >
      <WithProgress busy={status === 'saving'} percent={percent}>
        {status === 'silent' ? <VolumeX /> : status === 'failed' ? <RotateCcw /> : <Music />}
        <span className={word}>{label}</span>
      </WithProgress>
    </Button>
  )
}

/** A button's content, or while it works, how far along it is (a spinner until the size is known). */
function WithProgress({ busy, percent, children }: { busy: boolean; percent: number | null; children: ReactNode }) {
  if (!busy) return children
  if (percent === null) return <LoaderCircle className="animate-spin" />
  return <span className="font-mono text-xs tabular-nums">{percent}%</span>
}

/** The whole percent of a download in progress, when its size is known. */
function usePercent(key: string): number | null {
  const progress = useSyncExternalStore(subscribeProgress, () => progressOf(key))
  if (!progress?.total) return null
  // 99% at most: a merge still has work to do once the files are in.
  return Math.min(99, Math.floor((progress.loaded / progress.total) * 100))
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
