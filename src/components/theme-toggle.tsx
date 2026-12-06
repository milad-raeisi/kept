import { useEffect, useState } from 'react'
import { Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'

const storageKey = 'video-dl-theme'

function savedTheme() {
  try {
    const value = localStorage.getItem(storageKey)
    if (value === 'dark' || value === 'light') return value
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return null
}

export function ThemeToggle() {
  const [choice, setChoice] = useState(savedTheme)
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))

  useEffect(() => {
    const system = matchMedia('(prefers-color-scheme: dark)')
    function apply() {
      const active = choice ? choice === 'dark' : system.matches
      document.documentElement.classList.toggle('dark', active)
      document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = active ? '#0a0a0a' : '#ffffff'
      setDark(active)
    }
    function sync(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) setChoice(savedTheme())
    }
    apply()
    system.addEventListener('change', apply)
    window.addEventListener('storage', sync)
    return () => {
      system.removeEventListener('change', apply)
      window.removeEventListener('storage', sync)
    }
  }, [choice])

  function toggle() {
    const next = dark ? 'light' : 'dark'
    setChoice(next)
    try {
      localStorage.setItem(storageKey, next)
    } catch {
      // The selection still applies for this session.
    }
  }

  const label = dark ? 'Switch to light theme' : 'Switch to dark theme'
  return (
    <Button
      variant="ghost"
      size="icon"
      type="button"
      className="size-9 rounded-full text-muted-foreground hover:text-foreground"
      onClick={toggle}
      aria-label={label}
      title={label}
    >
      {dark ? <Sun /> : <Moon />}
    </Button>
  )
}
