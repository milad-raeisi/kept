import { useState, type ReactNode } from 'react'
import { Check, Copy, MonitorDown } from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'

type Device = 'android' | 'iphone'

const isIOS = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)

/** Opening this address with a post link after it fetches and saves that post. */
const SHORTCUT_ADDRESS = `${window.location.origin}${import.meta.env.BASE_URL}?link=`

/**
 * How to get video-dl into the phone's share menu. Android lists installed
 * web apps there (manifest "share_target"); iOS doesn't, so on an iPhone a
 * Shortcut stands in for it.
 */
export function ShareSetup({ install }: { install: (() => void) | null }) {
  const [device, setDevice] = useState<Device>(() => (isIOS() ? 'iphone' : 'android'))
  const [copied, setCopied] = useState(false)

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(SHORTCUT_ADDRESS)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // The address is on screen to copy by hand.
    }
  }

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
        Open the <b>Shortcuts</b> app, tap <b>+</b>, and name the new shortcut <b>video-dl</b>.
      </>,
      <>
        Tap <Key>ⓘ</Key> and turn on <b>Show in Share Sheet</b>.
      </>,
      <>
        Add the action <b>Open URLs</b>. Paste this as its address, then add <b>Shortcut Input</b> right after it:
        <span className="mt-2 flex items-center gap-1 rounded-lg border bg-muted/60 py-1 pr-1 pl-2.5">
          <code className="min-w-0 flex-1 truncate font-mono text-xs">{SHORTCUT_ADDRESS}</code>
          <Button size="icon-sm" variant="ghost" onClick={copyAddress} aria-label="Copy address">
            {copied ? <Check /> : <Copy />}
          </Button>
        </span>
      </>,
      <>
        Now tap <b>Share</b> on any post and pick <b>video-dl</b>. It opens here and the download starts.
      </>,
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
