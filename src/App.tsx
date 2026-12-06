import { useEffect, useRef, useState } from 'react'
import { Effect } from '@animate-ui/react/primitives/effects/effect'
import { MonitorDown } from 'lucide-react'
import { PlatformPanel, type PanelState } from '@/components/platform-panel'
import { ThemeToggle } from '@/components/theme-toggle'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useInstallPrompt } from '@/hooks/use-install-prompt'
import { extractMedia } from '@/lib/extract'
import { takeIncomingLink } from '@/lib/incoming'
import { PLATFORMS, PLATFORM_ORDER, detectPlatform, parseLink, type Platform } from '@/lib/platforms'

type Panel = { url: string; state: PanelState }

const EMPTY_PANEL: Panel = { url: '', state: { status: 'idle' } }

export default function App() {
  const [tab, setTab] = useState<Platform>('instagram')
  const [panels, setPanels] = useState<Record<Platform, Panel>>({
    instagram: EMPTY_PANEL,
    twitter: EMPTY_PANEL,
    linkedin: EMPTY_PANEL,
  })
  const requests = useRef<Partial<Record<Platform, AbortController>>>({})

  function update(platform: Platform, patch: Partial<Panel>) {
    setPanels((current) => ({ ...current, [platform]: { ...current[platform], ...patch } }))
  }

  const install = useInstallPrompt()

  // A link shared to the installed app, or opened via web+videodl:
  // fetch it and save the files straight away.
  useEffect(() => {
    const link = takeIncomingLink()
    if (link) void fetchMedia(detectPlatform(link) ?? 'instagram', link, true)
    // Only on launch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function fetchMedia(from: Platform, rawUrl: string, autoSave = false) {
    const url = rawUrl.trim()
    const platform = detectPlatform(url)
    if (!platform) {
      const message = parseLink(url)
        ? 'Only Instagram, X and LinkedIn links work here.'
        : `Paste a full ${PLATFORMS[from].label} link, starting with https://`
      update(from, { url, state: { status: 'error', message } })
      return
    }

    // Show the link's own tab; a link pasted into another tab moves there.
    if (platform !== from) update(from, { url: '' })
    setTab(platform)

    requests.current[platform]?.abort()
    const controller = new AbortController()
    requests.current[platform] = controller
    update(platform, { url, state: { status: 'loading' } })

    try {
      const { items } = await extractMedia(url, controller.signal)
      update(platform, { state: { status: 'done', items, autoSave } })
    } catch (error) {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message : 'Something went wrong.'
      update(platform, { state: { status: 'error', message } })
    }
  }

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-2xl flex-col gap-10 px-4 py-16 sm:py-24">
      <Effect fade blur slide={{ offset: 12 }}>
        <header className="flex flex-col gap-2">
          <div className="flex items-start justify-between gap-4">
            <h1 className="text-3xl font-semibold tracking-tight">Save photos & videos</h1>
            <div className="flex shrink-0 items-center gap-2">
              <ThemeToggle />
              {install && (
                <Button variant="outline" size="sm" onClick={install}>
                  <MonitorDown />
                  Install
                </Button>
              )}
            </div>
          </div>
          <p className="text-muted-foreground">
            Paste a post link from Instagram, X or LinkedIn and download everything in it.
          </p>
        </header>
      </Effect>

      <Effect fade blur slide={{ offset: 12 }} delay={80}>
        <Tabs value={tab} onValueChange={(value) => setTab(value as Platform)} className="gap-4">
          <TabsList className="w-full group-data-horizontal/tabs:h-10">
            {PLATFORM_ORDER.map((platform) => {
              const { label, Icon } = PLATFORMS[platform]
              return (
                <TabsTrigger key={platform} value={platform}>
                  <Icon />
                  {label}
                </TabsTrigger>
              )
            })}
          </TabsList>

          {PLATFORM_ORDER.map((platform) => (
            <TabsContent key={platform} value={platform}>
              <PlatformPanel
                platform={platform}
                url={panels[platform].url}
                state={panels[platform].state}
                onUrlChange={(url) => update(platform, { url })}
                onSubmit={(url) => fetchMedia(platform, url)}
              />
            </TabsContent>
          ))}
        </Tabs>
      </Effect>

      <footer className="mt-auto text-center text-xs text-muted-foreground">
        Public posts only. Install the app to share posts to it from other apps.
      </footer>
    </main>
  )
}
