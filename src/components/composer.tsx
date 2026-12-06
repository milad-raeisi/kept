import { useRef, type ClipboardEvent, type FormEvent } from 'react'
import { ArrowRight, ClipboardPaste, Link2, LoaderCircle, X } from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PLATFORMS, PLATFORM_ORDER, detectPlatform, type Platform } from '@/lib/platforms'

type ComposerProps = {
  url: string
  busy: boolean
  onUrlChange: (url: string) => void
  onSubmit: (url: string) => void
}

/** The link box. The site is worked out from the link; no need to pick one. */
export function Composer({ url, busy, onUrlChange, onSubmit }: ComposerProps) {
  const field = useRef<HTMLInputElement>(null)
  const detected = detectPlatform(url)
  const FieldIcon = detected ? PLATFORMS[detected].Icon : Link2

  function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (url.trim()) onSubmit(url)
    else field.current?.focus()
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
      field.current?.focus()
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <form
        onSubmit={submit}
        className="flex flex-col gap-2 rounded-[1.25rem] border bg-card/85 p-2 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_16px_40px_-20px_rgb(0_0_0/0.22)] backdrop-blur-xl transition-[border-color,box-shadow] focus-within:border-ring/60 focus-within:ring-4 focus-within:ring-ring/15 sm:flex-row dark:bg-card/50 dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_16px_40px_-20px_rgb(0_0_0/0.8)]"
      >
        <div className="relative flex-1">
          <FieldIcon
            className={cn(
              'pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 transition-colors',
              detected ? 'text-foreground' : 'text-muted-foreground',
            )}
          />
          <input
            ref={field}
            name="url"
            value={url}
            onChange={(event) => onUrlChange(event.target.value)}
            onPaste={handlePaste}
            placeholder="Paste a link to a post or video"
            aria-label="Post link"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            className="h-12 w-full min-w-0 rounded-xl bg-muted/70 pr-12 pl-11 text-base outline-none placeholder:text-muted-foreground/80 sm:text-[15px] dark:bg-input/25"
          />
          <div className="absolute inset-y-0 right-1.5 flex items-center">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-9 rounded-lg text-muted-foreground"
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
        <Button type="submit" className="h-12 rounded-xl px-6 text-[15px]" disabled={busy}>
          {busy ? <LoaderCircle className="animate-spin" /> : null}
          {busy ? 'Fetching' : 'Fetch'}
          {busy ? null : <ArrowRight />}
        </Button>
      </form>

      <SupportedSites active={detected} />
    </div>
  )
}

/** The sites links are accepted from; the one the current link is from lights up. */
function SupportedSites({ active }: { active: Platform | null }) {
  return (
    <div className="flex flex-col items-center gap-2.5">
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {active ? `${PLATFORMS[active].label} · ${PLATFORMS[active].hint}` : 'Works with links from'}
      </p>
      {/* All ten stay on one row down to 360px-wide phones. */}
      <ul aria-label="Supported sites" className="flex flex-wrap items-center justify-center gap-1">
        {PLATFORM_ORDER.map((platform) => {
          const { label, Icon } = PLATFORMS[platform]
          return (
            <li key={platform}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    role="img"
                    aria-label={label}
                    className={cn(
                      'grid size-7 place-items-center rounded-full text-muted-foreground transition-all duration-300 sm:size-9',
                      active === platform && 'scale-110 bg-foreground text-background shadow-sm',
                      active && active !== platform && 'opacity-30',
                    )}
                  >
                    <Icon className="size-4" />
                  </span>
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
