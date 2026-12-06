import { useEffect, useRef, useState } from 'react'
import { Effect } from '@animate-ui/react/primitives/effects/effect'
import { Layers, MonitorDown, Share2, ShieldCheck } from 'lucide-react'
import { Composer } from '@/components/composer'
import { AnimatedLogo, LogoMark, type LogoMood } from '@/components/logo'
import { Results, type PanelState } from '@/components/results'
import { ShareSetup } from '@/components/share-setup'
import { ThemeToggle } from '@/components/theme-toggle'
import { Button } from '@/components/ui/button'
import { useInstallPrompt } from '@/hooks/use-install-prompt'
import { extractMedia } from '@/lib/extract'
import { takeIncomingLink } from '@/lib/incoming'
import { detectPlatform, parseLink } from '@/lib/platforms'

const FEATURES = [
  { Icon: Layers, title: 'Every file in the post', text: 'Carousels, reels and videos, each in its original quality.' },
  { Icon: Share2, title: 'Share without saving', text: 'Send a photo or video straight to another app or a friend.' },
  { Icon: ShieldCheck, title: 'Private by design', text: 'Runs in your browser. No account, and nothing about you is stored.' },
]

// Opened from the home screen: already installed, so no need for the setup guide.
const installed = matchMedia('(display-mode: standalone)').matches

// A post shared to the installed app or the iPhone Shortcut, or opened via
// web+kept:. Read once, as the page loads.
const incoming = takeIncomingLink()

export default function App() {
  const [url, setUrl] = useState('')
  const [state, setState] = useState<PanelState>(() =>
    incoming && !incoming.link
      ? { status: 'error', message: "What you shared had no link in it. Copy the post's link and paste it here." }
      : { status: 'idle' },
  )
  const [mood, setMood] = useState<LogoMood>(incoming && !incoming.link ? 'error' : 'idle')
  const request = useRef<AbortController | null>(null)
  const install = useInstallPrompt()

  // Fetch a link that came with the page and save the files straight away.
  useEffect(() => {
    if (incoming?.link) void fetchMedia(incoming.link, true)
    // Only on launch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function fetchMedia(rawUrl: string, autoSave = false) {
    const link = rawUrl.trim()
    setUrl(link)
    request.current?.abort()

    if (!detectPlatform(link)) {
      const message = parseLink(link)
        ? "That site isn't supported yet. Use a link from one of the sites listed."
        : 'Paste the full link, starting with https://'
      setState({ status: 'error', message })
      setMood('error')
      return
    }

    const controller = new AbortController()
    request.current = controller
    setState({ status: 'loading' })
    setMood('busy')

    try {
      const { platform, items } = await extractMedia(link, controller.signal)
      setState({ status: 'done', platform, items, autoSave })
      setMood('done')
    } catch (error) {
      if (controller.signal.aborted) return
      setState({ status: 'error', message: error instanceof Error ? error.message : 'Something went wrong.' })
      setMood('error')
    }
  }

  return (
    <div className="relative isolate flex min-h-svh flex-col overflow-x-clip">
      <Backdrop />

      <header className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between px-5 sm:px-8">
        <a
          href={import.meta.env.BASE_URL}
          className="flex items-center gap-2.5 rounded-md text-[15px] font-semibold tracking-tight outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <LogoMark className="size-6" />
          Kept
        </a>
        <div className="flex items-center gap-1.5">
          {install && (
            <Button variant="outline" size="sm" className="h-8 rounded-full px-3" onClick={install}>
              <MonitorDown />
              Install app
            </Button>
          )}
          <ThemeToggle />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col items-center px-5 pt-2 pb-20 sm:px-8 sm:pt-6">
        <Effect fade zoom={{ initialScale: 0.9 }} blur>
          <AnimatedLogo mood={mood} className="size-36 cursor-grab sm:size-44" />
        </Effect>

        <Effect fade blur slide={{ offset: 14 }} delay={90}>
          <h1 className="bg-linear-to-b from-foreground to-foreground/60 bg-clip-text pb-1 text-center text-[2.6rem] leading-[1.04] font-semibold tracking-[-0.045em] text-balance text-transparent sm:text-6xl">
            Keep any post,
            <br />
            in full quality.
          </h1>
        </Effect>

        <Effect fade blur slide={{ offset: 14 }} delay={160}>
          <p className="mt-5 max-w-lg text-center text-base text-pretty text-muted-foreground sm:text-lg">
            Photos and videos from Instagram, YouTube, TikTok and more. Save them, or share them straight to any app.
          </p>
        </Effect>

        <Effect fade blur slide={{ offset: 14 }} delay={230} className="mt-10 w-full">
          <Composer url={url} busy={state.status === 'loading'} onUrlChange={setUrl} onSubmit={fetchMedia} />
          <div className="mt-10 empty:hidden">
            <Results state={state} />
          </div>
        </Effect>

        {state.status === 'idle' && (
          <Effect fade blur slide={{ offset: 14 }} delay={300} className="mt-16 w-full sm:mt-20">
            <section
              aria-label="Features"
              className="grid gap-px overflow-hidden rounded-2xl border bg-border sm:grid-cols-3"
            >
              {FEATURES.map(({ Icon, title, text }) => (
                <div key={title} className="flex gap-4 bg-background p-5 sm:block sm:p-6">
                  <Icon className="size-5 shrink-0" strokeWidth={1.5} />
                  <div>
                    <h2 className="text-sm font-medium sm:mt-4">{title}</h2>
                    <p className="mt-1 text-sm text-pretty text-muted-foreground">{text}</p>
                  </div>
                </div>
              ))}
            </section>
            {!installed && (
              <div className="mt-4">
                <ShareSetup install={install} />
              </div>
            )}
          </Effect>
        )}
      </main>

      <footer className="mx-auto flex w-full max-w-5xl flex-col items-center justify-between gap-2 px-5 py-6 text-xs text-muted-foreground sm:flex-row sm:px-8">
        <span>Public posts only. Files go from the platform straight to you.</span>
        <a
          href="https://github.com/milad-raeisi/kept"
          target="_blank"
          rel="noreferrer"
          className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          Source on GitHub
        </a>
      </footer>
    </div>
  )
}

/** A faint dot grid and a soft light behind the logo. */
function Backdrop() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[46rem] overflow-hidden">
      <div className="absolute inset-0 [background-image:radial-gradient(var(--border)_1px,transparent_1px)] [background-size:24px_24px] [mask-image:radial-gradient(ellipse_70%_60%_at_50%_0%,#000_30%,transparent_100%)]" />
      <div className="absolute top-[-14rem] left-1/2 h-[40rem] w-[64rem] -translate-x-1/2 [--glow:3.5%] [background:radial-gradient(closest-side,color-mix(in_oklch,var(--foreground)_var(--glow),transparent),transparent)] dark:[--glow:9%]" />
    </div>
  )
}
