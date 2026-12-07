import { ExtractError, fetchPage, type RelayedPage } from '@/lib/relay'
import { MESSAGES, canPlay, imageExt, toNumber, type Extractor, type RawItem } from './common'

/**
 * TikTok: the post page carries the whole post as JSON, read through the
 * relay. Photos and covers load straight from the browser. A video file only
 * downloads with the tt_chain_token cookie its own page set and a TikTok
 * Referer, so the relay's /tiktok route reads the page again and streams the
 * file in the same request.
 */
export const extractTikTok: Extractor = async (url, signal) => {
  let post = postLink(url)
  let page: RelayedPage | null = null
  if (!post) {
    if (!isShortLink(url)) throw new ExtractError(TEXT.link)
    page = await fetchPage(`https://${url.hostname}${url.pathname}`, signal)
    if (page.status === 429) throw new ExtractError(MESSAGES.rateLimited)
    post = postLink(new URL(page.finalUrl))
    if (!post) throw new ExtractError(TEXT.brokenLink)
  }

  // Only the /video/ page carries the post's data, photo posts included.
  const canonical = `https://www.tiktok.com/@${post.user}/video/${post.id}`
  if (!page || !samePage(page.finalUrl, canonical)) page = await fetchPage(canonical, signal)
  if (page.status === 429) throw new ExtractError(MESSAGES.rateLimited)

  const item = readPost(page.text, post.id)
  const images = item.imagePost?.images
  // A slideshow's sound is its music, a file of its own (the one thing yt-dlp saves of a slideshow).
  if (images?.length) return [...images.flatMap(toImage), ...toMusic(item.music)]
  const video = item.video ? toVideo(item.video, post.id) : null
  return video ? [video] : []
}

const TEXT = {
  link: 'Open the TikTok post itself and copy its link (it contains /video/ or /photo/).',
  brokenLink: 'This TikTok link is broken or has expired. Copy the link from the post again.',
  unreadable: "TikTok sent a page this app can't read. Try again in a moment.",
  private: "This TikTok is private or shared only with some people, so it can't be downloaded.",
  region: "TikTok blocks this post in the region the relay runs from, so it can't be downloaded.",
  adults: "TikTok shows this post only to signed-in adults, so it can't be downloaded here.",
}

type Post = { id: string; user: string }

/** The post's id and author, from tiktok.com/@user/video/…, /@user/photo/… or m.tiktok.com/v/….html. */
function postLink(url: URL): Post | null {
  if (!isTikTok(url)) return null
  const match = url.pathname.match(/^\/(?:@([^/]*)\/(?:video|photo)|v)\/(\d+)/)
  return match ? { id: match[2], user: match[1] ?? '' } : null
}

/** vm.tiktok.com/…, vt.tiktok.com/… and tiktok.com/t/…, which redirect to the post. */
function isShortLink(url: URL): boolean {
  if (!isTikTok(url)) return false
  const host = url.hostname.toLowerCase()
  if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') return /^\/\w+/.test(url.pathname)
  return /^\/t\/\w+/.test(url.pathname)
}

function isTikTok(url: URL): boolean {
  const host = url.hostname.toLowerCase()
  return host === 'tiktok.com' || host.endsWith('.tiktok.com')
}

function samePage(finalUrl: string, canonical: string): boolean {
  const landed = new URL(finalUrl)
  return `${landed.origin}${landed.pathname}` === canonical
}

type Address = { Width?: number; Height?: number; UrlKey?: string; UrlList?: string[] }
type Variant = { CodecType?: string; Bitrate?: number; PlayAddr?: Address }

/** A sound-only file of a video. Its links need the same cookie as the video's. */
type AudioTrack = { Bitrate?: number; UrlList?: { MainUrl?: string; BackupUrl?: string } }

type TikTokVideo = {
  width?: number
  height?: number
  cover?: string
  originCover?: string
  playAddr?: string
  PlayAddrStruct?: Address
  bitrateInfo?: Variant[]
  bitrateAudioInfo?: AudioTrack[]
}

type TikTokImage = { imageURL?: { urlList?: string[] }; imageWidth?: number; imageHeight?: number }

type TikTokMusic = { playUrl?: string; coverLarge?: string; coverMedium?: string }

type TikTokItem = { id?: string; video?: TikTokVideo; imagePost?: { images?: TikTokImage[] }; music?: TikTokMusic }

type VideoDetail = { statusCode?: number; itemInfo?: { itemStruct?: TikTokItem } }

/** TikTok's web app treats these as viewable: 10229 and 10230 only put a content warning over the post. */
const VIEWABLE = new Set([0, 10229, 10230])

function readPost(html: string, id: string): TikTokItem {
  const json = html.match(/<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/)?.[1]
  let detail: VideoDetail | undefined
  try {
    detail = json ? JSON.parse(json)?.__DEFAULT_SCOPE__?.['webapp.video-detail'] : undefined
  } catch {
    // handled below
  }
  // TikTok's bot check answers with a "Please wait..." page instead.
  if (!detail) throw new ExtractError(html.includes('_wafchallengeid') ? MESSAGES.rateLimited : TEXT.unreadable)

  const status = detail.statusCode ?? 0
  if (!VIEWABLE.has(status)) throw new ExtractError(unavailable(status))
  const item = detail.itemInfo?.itemStruct
  if (!item || item.id !== id) throw new ExtractError(MESSAGES.notFound)
  return item
}

/** TikTok's own status codes, named after its web app's list. */
function unavailable(status: number): string {
  switch (status) {
    case 10216: // VideoPrivateByUser
    case 10222: // UserPrivate
    case 10240: // VideoFriendsOnly
    case 10242: // VideoUserBlockedByAuthor
    case 203005: // VideoSubscribersOnly
      return TEXT.private
    case 10231: // VideoGeofenceBlock
    case 203007: // VideoStateFencing
      return TEXT.region
    case 10213: // VideoLowAgeM
    case 10214: // VideoLowAgeT
      return TEXT.adults
    case 10000: // captcha
    case 10113: // SharkSlide
    case 10114: // SharkBlock
      return MESSAGES.rateLimited
    default: // 10204 VideoNotExist, 10241 VideoDeleted, 10202 UserNotExist, under review, …
      return MESSAGES.notFound
  }
}

function toImage(image: TikTokImage): RawItem[] {
  const url = image.imageURL?.urlList?.find(isMediaUrl)
  if (!url) return []
  return [{
    type: 'image',
    url,
    preview: url,
    width: toNumber(image.imageWidth),
    height: toNumber(image.imageHeight),
    ext: imageExt(url),
  }]
}

function toVideo(video: TikTokVideo, id: string): RawItem | null {
  const file = bestFile(video)
  const url = file?.UrlList?.find(isMediaUrl) ?? (isMediaUrl(video.playAddr) ? video.playAddr : null)
  if (!url) return null
  const item: RawItem = {
    type: 'video',
    url,
    preview: [video.cover, video.originCover].find(isMediaUrl) ?? null,
    width: toNumber(file?.Width) ?? toNumber(video.width),
    height: toNumber(file?.Height) ?? toNumber(video.height),
    ext: 'mp4',
    relayPath: relayPath(id, file?.UrlKey),
    // The file links need the cookie TikTok's page set, so even playing goes through the relay.
    relayOnly: true,
  }

  // The sound on its own, for saving it and for merging with a sharper picture.
  const audio = bestAudio(video)
  if (!audio) return item
  item.audio = { url: audio, relayPath: `/tiktok?${new URLSearchParams({ id, audio: '1' })}` }

  // TikTok's 1080p is often HEVC only, and picture only (yt-dlp marks it so).
  // Merged with the sound, it is the sharpest version; only offered where
  // this browser can play HEVC, so the saved file plays here.
  const hevc = sharpestHevc(video)
  const hevcUrl = hevc?.UrlList?.find(isMediaUrl)
  if (hevc?.UrlKey && hevcUrl && area(hevc) > area(file ?? undefined) && canPlay(HEVC)) {
    item.hd = { url: hevcUrl, relayPath: relayPath(id, hevc.UrlKey), width: toNumber(hevc.Width), height: toNumber(hevc.Height) }
  }
  return item
}

const HEVC = 'video/mp4; codecs="hvc1.1.6.L120.90"'

function relayPath(id: string, key: string | undefined): string {
  const params = new URLSearchParams({ id })
  if (key) params.set('key', key)
  return `/tiktok?${params}`
}

/** The richest sound-only file, when TikTok lists them (bitrateAudioInfo). */
function bestAudio(video: TikTokVideo): string | null {
  const tracks = [...(video.bitrateAudioInfo ?? [])].sort((a, b) => (b.Bitrate ?? 0) - (a.Bitrate ?? 0))
  for (const track of tracks) {
    const url = [track.UrlList?.MainUrl, track.UrlList?.BackupUrl].find(isMediaUrl)
    if (url) return url
  }
  return null
}

/** The largest HEVC (hvc1) picture-only file. */
function sharpestHevc(video: TikTokVideo): Address | null {
  const files = (video.bitrateInfo ?? []).filter(
    (variant) => isHvc1(variant) && variant.PlayAddr?.UrlList?.some(isMediaUrl),
  )
  files.sort((a, b) => area(b.PlayAddr) - area(a.PlayAddr) || (b.Bitrate ?? 0) - (a.Bitrate ?? 0))
  return files[0]?.PlayAddr ?? null
}

function isHvc1(variant: Variant): boolean {
  return /hvc1/i.test(variant.CodecType ?? '')
}

/** A slideshow's music. Its CDN allows other sites and needs no cookie, so it loads directly. */
function toMusic(music: TikTokMusic | undefined): RawItem[] {
  const url = music?.playUrl
  if (!isMediaUrl(url)) return []
  // As yt-dlp reads it: mime_type=audio_mpeg is an MP3; anything else, AAC in an M4A.
  const ext = /mpeg|mp3/i.test(new URL(url).searchParams.get('mime_type') ?? '') ? 'mp3' : 'm4a'
  return [{
    type: 'audio',
    url,
    preview: [music?.coverLarge, music?.coverMedium].find(isMediaUrl) ?? null,
    width: null,
    height: null,
    ext,
  }]
}

/**
 * The sharpest H.264 file, which plays and shares everywhere; another codec
 * only when there's no H.264. These have no watermark; downloadAddr does.
 * Not bytevc2, and not hvc1: those files have no sound.
 */
function bestFile(video: TikTokVideo): Address | null {
  const files = (video.bitrateInfo ?? []).filter(
    (variant) =>
      variant.PlayAddr?.UrlList?.some(isMediaUrl) && !/bytevc2/i.test(variant.CodecType ?? '') && !isHvc1(variant),
  )
  files.sort(
    (a, b) =>
      Number(isH264(b)) - Number(isH264(a)) ||
      area(b.PlayAddr) - area(a.PlayAddr) ||
      (b.Bitrate ?? 0) - (a.Bitrate ?? 0),
  )
  return files[0]?.PlayAddr ?? video.PlayAddrStruct ?? null
}

function isH264(variant: Variant): boolean {
  return /^h264/i.test(variant.CodecType ?? '')
}

function area(address: Address | undefined): number {
  return (toNumber(address?.Width) ?? 0) * (toNumber(address?.Height) ?? 0)
}

/** A file on TikTok's servers. Not www.tiktok.com/aweme/…: it redirects to a link that refuses (yt-dlp issue 11034). */
function isMediaUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return /^https:\/\/(?!www\.)[\w.-]+\.(?:tiktok\.com|tiktokcdn(?:-us|-eu)?\.com)\//i.test(value)
}
