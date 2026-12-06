import type { ComponentType, SVGProps } from 'react'
import { InstagramIcon, LinkedInIcon, XIcon } from '@/components/brand-icons'

export type Platform = 'instagram' | 'twitter' | 'linkedin'

type PlatformInfo = {
  label: string
  Icon: ComponentType<SVGProps<SVGSVGElement>>
  placeholder: string
  hint: string
}

export const PLATFORM_ORDER: Platform[] = ['instagram', 'twitter', 'linkedin']

export const PLATFORMS: Record<Platform, PlatformInfo> = {
  instagram: {
    label: 'Instagram',
    Icon: InstagramIcon,
    placeholder: 'https://www.instagram.com/p/…',
    hint: 'Posts, reels and carousels.',
  },
  twitter: {
    label: 'X',
    Icon: XIcon,
    placeholder: 'https://x.com/user/status/…',
    hint: 'Photos, videos and GIFs in a post.',
  },
  linkedin: {
    label: 'LinkedIn',
    Icon: LinkedInIcon,
    placeholder: 'https://www.linkedin.com/posts/…',
    hint: 'Videos and photos in a post.',
  },
}

export function parseLink(text: string): URL | null {
  try {
    const url = new URL(text.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null
  } catch {
    return null
  }
}

export function detectPlatform(text: string): Platform | null {
  const url = parseLink(text)
  if (!url) return null
  const host = url.hostname.toLowerCase()
  const on = (domain: string) => host === domain || host.endsWith(`.${domain}`)
  if (on('instagram.com')) return 'instagram'
  if (on('x.com') || on('twitter.com')) return 'twitter'
  if (on('linkedin.com')) return 'linkedin'
  return null
}
