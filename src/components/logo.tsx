import { useEffect, useRef, useState, type SVGProps } from 'react'
import { cn } from 'cn'
import type { LogoMood, LogoScene } from '@/lib/logo-scene'

export type { LogoMood }

/** The flat mark, the same drawing as the favicon. Follows the theme. */
export function LogoMark({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={className} {...props}>
      <rect width="32" height="32" rx="8" className="fill-foreground" />
      <path
        d="M16 8v12m-5-5 5 5 5-5M10 24h12"
        fill="none"
        className="stroke-background"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * The logo in 3D (three.js), moving with what the app is doing. The flat
 * mark shows until the 3D one has drawn, and stays if WebGL isn't available.
 */
export function AnimatedLogo({ mood, className }: { mood: LogoMood; className?: string }) {
  const host = useRef<HTMLDivElement>(null)
  const scene = useRef<LogoScene | null>(null)
  const latestMood = useRef(mood)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    latestMood.current = mood
    scene.current?.setMood(mood)
  }, [mood])

  useEffect(() => {
    let cancelled = false
    // three.js loads after the page, so it never delays the first paint.
    import('@/lib/logo-scene')
      .then(({ createLogoScene }) => {
        if (cancelled || !host.current) return
        const created = createLogoScene(host.current, {
          onReady: () => setReady(true),
          onLost: () => setReady(false),
        })
        created.setMood(latestMood.current)
        scene.current = created
      })
      .catch(() => {
        // No WebGL, or the file failed to load: the flat mark stays.
      })
    return () => {
      cancelled = true
      scene.current?.dispose()
      scene.current = null
      setReady(false)
    }
  }, [])

  return (
    <div className={cn('relative select-none', className)} onPointerDown={() => scene.current?.spin()} aria-hidden>
      <LogoMark
        className={cn(
          'absolute top-[15%] left-1/5 w-3/5 drop-shadow-xl transition-opacity duration-700',
          ready && 'opacity-0',
        )}
      />
      <div
        ref={host}
        className={cn('absolute inset-0 opacity-0 transition-opacity duration-700', ready && 'opacity-100')}
      />
    </div>
  )
}
