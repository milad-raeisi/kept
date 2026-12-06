import { useEffect, useState } from 'react'

type InstallPromptEvent = Event & { prompt: () => Promise<void> }

/**
 * Returns a function that opens the browser's "Install app" dialog, or null
 * when the browser doesn't offer one (already installed, or not supported).
 */
export function useInstallPrompt(): (() => void) | null {
  const [event, setEvent] = useState<InstallPromptEvent | null>(null)

  useEffect(() => {
    const offer = (e: Event) => {
      e.preventDefault()
      setEvent(e as InstallPromptEvent)
    }
    const installed = () => setEvent(null)
    window.addEventListener('beforeinstallprompt', offer)
    window.addEventListener('appinstalled', installed)
    return () => {
      window.removeEventListener('beforeinstallprompt', offer)
      window.removeEventListener('appinstalled', installed)
    }
  }, [])

  if (!event) return null
  return () => {
    void event.prompt()
    setEvent(null)
  }
}
