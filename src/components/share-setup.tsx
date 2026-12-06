import { useState, type ReactNode } from 'react'
import { MonitorDown, Plus } from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'

type Device = 'android' | 'iphone'

const isIOS = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)

/**
 * The iPhone Shortcut, shared from iCloud. It shows up in the share menu as
 * "video-dl" and opens this site at ?link=<the shared post's link>, which
 * fetches the post and saves it (see src/lib/incoming.ts and the README).
 */
const SHORTCUT_LINK = 'https://www.icloud.com/shortcuts/f5e87a681ed54fa8b4ca710d732363b3'

/**
 * How to get video-dl into the phone's share menu. Android lists installed
 * web apps there (manifest "share_target"); iOS doesn't, so on an iPhone a
 * Shortcut stands in for it.
 */
export function ShareSetup({ install }: { install: (() => void) | null }) {
  const [device, setDevice] = useState<Device>(() => (isIOS() ? 'iphone' : 'android'))

  const steps: Record<Device, ReactNode[]> = {
    android: [
      install ? (
        <>
          Install the app:{' '}
          <Button size="xs" variant="outline" className="ml-0.5 align-middle" onClick={install}>
            <MonitorDown />
            Install app
          </Button>
        </>
      ) : (
        <>
          Install the app: in Chrome's menu <Key>⋮</Key>, tap <b>Install app</b> or <b>Add to Home screen</b>.
        </>
      ),
      <>
        In YouTube, Instagram, X or any other app, tap <b>Share</b> and pick <b>video-dl</b>. It may be under{' '}
        <b>More</b>.
      </>,
      <>video-dl opens, finds the photos and videos, and saves them.</>,
    ],
    iphone: [
      <>
        Add the video-dl shortcut:{' '}
        <Button size="xs" variant="outline" className="ml-0.5 align-middle" asChild>
          <a href={SHORTCUT_LINK} target="_blank" rel="noreferrer">
            <Plus />
            Get shortcut
          </a>
        </Button>
      </>,
      <>
        In YouTube, Instagram, X or any other app, tap <b>Share</b>, scroll down, and pick <b>video-dl</b>.
      </>,
      <>video-dl opens here, finds the photos and videos, and saves them.</>,
    ],
  }

  return (
    <section aria-labelledby="share-setup-title" className="rounded-2xl border p-5 sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="max-w-md">
          <h2 id="share-setup-title" className="text-sm font-medium">
            Save straight from the share menu
          </h2>
          <p className="mt-1 text-sm text-pretty text-muted-foreground">
            Share a post from any app to video-dl, and it opens and downloads the files on its own.
          </p>
        </div>
        <div className="inline-flex shrink-0 self-start rounded-lg bg-muted p-0.5 text-xs font-medium">
          {(['android', 'iphone'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={device === value}
              onClick={() => setDevice(value)}
              className={cn(
                'rounded-md px-3 py-1.5 text-muted-foreground transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                device === value && 'bg-background text-foreground shadow-xs dark:bg-input/40',
              )}
            >
              {value === 'android' ? 'Android' : 'iPhone'}
            </button>
          ))}
        </div>
      </div>

      <ol className="mt-5 flex flex-col gap-3.5 text-sm">
        {steps[device].map((step, index) => (
          <li key={`${device}-${index}`} className="flex gap-3">
            <span className="grid size-6 shrink-0 place-items-center rounded-full border font-mono text-[11px] text-muted-foreground">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1 pt-0.5 text-pretty [&_b]:font-medium">{step}</div>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Key({ children }: { children: ReactNode }) {
  return <kbd className="rounded-md border bg-muted px-1.5 py-0.5 font-sans text-xs">{children}</kbd>
}
