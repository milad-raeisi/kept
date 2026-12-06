import type { ComponentType, SVGProps } from 'react'
import {
  BlueskyIcon,
  FacebookIcon,
  InstagramIcon,
  LinkedInIcon,
  PinterestIcon,
  RedditIcon,
  ThreadsIcon,
  TikTokIcon,
  XIcon,
  YouTubeIcon,
} from '@/components/brand-icons'

export type Platform =
  | 'instagram'
  | 'youtube'
  | 'twitter'
  | 'tiktok'
  | 'facebook'
  | 'linkedin'
  | 'threads'
  | 'pinterest'
  | 'reddit'
  | 'bluesky'

type PlatformInfo = {
  label: string
  Icon: ComponentType<SVGProps<SVGSVGElement>>
  /** What the app finds in a post there. */
  hint: string
  /** Whether a link's hostname belongs to the platform. */
  owns: (host: string) => boolean
}

/** The order they are listed in: the most used first. */
export const PLATFORM_ORDER: Platform[] = [
  'instagram',
  'youtube',
  'twitter',
  'tiktok',
  'facebook',
  'linkedin',
  'threads',
  'pinterest',
  'reddit',
  'bluesky',
]

/** The host is one of these domains or a subdomain of one. */
const on =
  (...domains: string[]) =>
  (host: string) =>
    domains.some((domain) => host === domain || host.endsWith(`.${domain}`))

export const PLATFORMS: Record<Platform, PlatformInfo> = {
  instagram: {
    label: 'Instagram',
    Icon: InstagramIcon,
    hint: 'Posts, reels and carousels',
    owns: on('instagram.com', 'instagr.am'),
  },
  youtube: {
    label: 'YouTube',
    Icon: YouTubeIcon,
    hint: 'Videos and Shorts',
    owns: on('youtube.com', 'youtu.be', 'youtube-nocookie.com'),
  },
  twitter: {
    label: 'X',
    Icon: XIcon,
    hint: 'Photos, videos and GIFs',
    owns: on('x.com', 'twitter.com'),
  },
  tiktok: {
    label: 'TikTok',
    Icon: TikTokIcon,
    hint: 'Videos and photo slideshows',
    owns: on('tiktok.com'),
  },
  facebook: {
    label: 'Facebook',
    Icon: FacebookIcon,
    hint: 'Public videos, reels and photos',
    owns: on('facebook.com', 'fb.watch', 'fb.com'),
  },
  linkedin: {
    label: 'LinkedIn',
    Icon: LinkedInIcon,
    hint: 'Videos and photos',
    owns: on('linkedin.com', 'lnkd.in'),
  },
  threads: {
    label: 'Threads',
    Icon: ThreadsIcon,
    hint: 'Photos, videos and carousels',
    owns: on('threads.com', 'threads.net'),
  },
  pinterest: {
    label: 'Pinterest',
    Icon: PinterestIcon,
    hint: 'Pins, videos and idea pins',
    // pinterest.com, pinterest.co.uk, de.pinterest.com, … and pin.it short links
    owns: (host) => /(^|\.)pinterest\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host) || on('pin.it')(host),
  },
  reddit: {
    label: 'Reddit',
    Icon: RedditIcon,
    hint: 'Images, galleries and videos',
    owns: on('reddit.com', 'redd.it'),
  },
  bluesky: {
    label: 'Bluesky',
    Icon: BlueskyIcon,
    hint: 'Photos and videos',
    owns: on('bsky.app'),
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
  return PLATFORM_ORDER.find((platform) => PLATFORMS[platform].owns(host)) ?? null
}
