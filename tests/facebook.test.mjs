import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' })
after(() => vite.close())
const { extractFacebook } = await vite.ssrLoadModule('/src/lib/extractors/facebook.ts')

const videoId = '2349335842570097'
// Facebook names the encode's short side in the efg param ("…C3.720…").
const efg = (side) => encodeURIComponent(btoa(JSON.stringify({ vencode_tag: `xpv_progressive.FACEBOOK..C3.${side}.dash_h264` })))
const hd = `https://video.fxyz1-1.fna.fbcdn.net/o1/v/t2/f2/m366/hd.mp4?efg=${efg(720)}`
const sd = `https://video.fxyz1-1.fna.fbcdn.net/o1/v/t2/f2/m412/sd.mp4?efg=${efg(360)}`
const thumb = 'https://scontent.fxyz1-1.fna.fbcdn.net/v/t15.5256-10/thumb.jpg'
const photoFull = 'https://scontent.fxyz1-1.fna.fbcdn.net/v/t39.30808-6/photo_n.jpg?stp=dst-jpg_tt6&ctp=s1080x1440'
const photoSmall = 'https://scontent.fxyz1-1.fna.fbcdn.net/v/t39.30808-6/photo_n.jpg?stp=dst-jpg_tt6&ctp=p960x960'
const hdItem = { type: 'video', url: hd, preview: thumb, width: 720, height: 1280, ext: 'mp4' }

/** A page the way Facebook ships it: JSON in <script> tags, wrapped in its bootstrap layers. */
const page = (...data) =>
  data.map((d) => `<script type="application/json" data-sjs>${JSON.stringify({ require: [[0, 0, 0, { __bbox: { result: { data: d } } }]] })}</script>`).join('')

const video = (id, fields = {}) => ({
  __typename: 'Video',
  id,
  width: 1080,
  height: 1920,
  preferred_thumbnail: { image: { uri: thumb } },
  videoDeliveryLegacyFields: { browser_native_hd_url: hd, browser_native_sd_url: sd },
  ...fields,
})
const videoPage = (id, fields) => page({ video: { story: { attachments: [{ media: video(id, fields) }] } } })
const photo = (id) => ({
  __typename: 'Photo',
  id,
  image: { uri: photoSmall, width: 960, height: 1280 },
  viewer_image: { uri: photoFull, width: 1080, height: 1440 },
})

/** Answers like the relay: `route` gets the target URL and returns { text, finalUrl, status }. */
function mockRelay(t, route) {
  const requested = []
  t.mock.method(globalThis, 'fetch', async (input) => {
    const target = new URL(input).searchParams.get('url')
    requested.push(target)
    const { status = 200, finalUrl = target, text = '' } = route(new URL(target)) ?? {}
    return new Response(text, { status, headers: { 'X-Final-Url': finalUrl } })
  })
  return requested
}

test('video, reel and watch links on any subdomain return the HD MP4 at its real size', async (t) => {
  const requested = mockRelay(t, () => ({ text: videoPage(videoId) }))
  const forms = {
    [`https://www.facebook.com/Meta/videos/${videoId}/`]: `https://www.facebook.com/Meta/videos/${videoId}/`,
    [`https://www.facebook.com/Meta/videos/a-title-slug/${videoId}/`]: `https://www.facebook.com/Meta/videos/a-title-slug/${videoId}/`,
    [`https://m.facebook.com/reel/${videoId}?mibextid=abc`]: `https://www.facebook.com/reel/${videoId}?mibextid=abc`,
    [`https://web.facebook.com/watch/?v=${videoId}`]: `https://www.facebook.com/watch/?v=${videoId}`,
    [`https://facebook.com/watch?v=${videoId}`]: `https://www.facebook.com/watch?v=${videoId}`,
    [`https://www.facebook.com/video.php?v=${videoId}`]: `https://www.facebook.com/video.php?v=${videoId}`,
  }
  for (const [link, target] of Object.entries(forms)) {
    assert.deepEqual(await extractFacebook(new URL(link)), [hdItem], link)
    assert.equal(requested.at(-1), target, link)
  }
})

test('a reel page also lists the next reels; only the linked one is returned', async (t) => {
  mockRelay(t, () => ({
    text: page(
      { viewer: { lasso_blue_feed: { edges: [{ node: { playback_video: video('111', { videoDeliveryLegacyFields: { browser_native_hd_url: sd } }) } }] } } },
      { video: { id: videoId, creation_story: { short_form_video_context: { playback_video: video(videoId) } } } },
    ),
  }))
  assert.deepEqual(await extractFacebook(new URL(`https://www.facebook.com/reel/${videoId}`)), [hdItem])
})

test('without an HD file the SD one is used, and older field names still work', async (t) => {
  const pages = {
    legacy: videoPage(videoId, { videoDeliveryLegacyFields: { browser_native_hd_url: null, browser_native_sd_url: sd } }),
    playable: videoPage(videoId, { videoDeliveryLegacyFields: null, playable_url_quality_hd: hd, playable_url: sd }),
    progressive: videoPage(videoId, {
      videoDeliveryLegacyFields: null,
      videoDeliveryResponseFragment: { videoDeliveryResponseResult: { progressive_urls: [
        { progressive_url: sd, metadata: { quality: 'SD' } },
        { progressive_url: hd, metadata: { quality: 'HD' } },
      ] } },
    }),
  }
  let current = ''
  mockRelay(t, () => ({ text: pages[current] }))
  const link = new URL(`https://www.facebook.com/reel/${videoId}`)
  current = 'legacy'
  assert.deepEqual(await extractFacebook(link), [{ ...hdItem, url: sd, width: 360, height: 640 }])
  current = 'playable'
  assert.deepEqual(await extractFacebook(link), [hdItem])
  current = 'progressive'
  assert.deepEqual(await extractFacebook(link), [hdItem])
})

test('a video offered only as a stream says it cannot be saved as one file', async (t) => {
  mockRelay(t, () => ({
    text: videoPage(videoId, { videoDeliveryLegacyFields: { dash_manifest_url: 'https://www.facebook.com/x.mpd', browser_native_hd_url: null, browser_native_sd_url: null } }),
  }))
  await assert.rejects(extractFacebook(new URL(`https://www.facebook.com/reel/${videoId}`)), /stream/)
})

test('fb.watch and share links follow the redirect to the video', async (t) => {
  const landing = `https://www.facebook.com/Meta/videos/${videoId}/?rdid=x&share_url=y`
  const requested = mockRelay(t, () => ({ finalUrl: landing, text: videoPage(videoId) }))
  for (const link of ['https://fb.watch/qDNVBPNpKj/', 'https://www.facebook.com/share/v/1GdMNgXLSG/', 'https://m.facebook.com/share/r/1Y37zYXLwJ/']) {
    assert.deepEqual(await extractFacebook(new URL(link)), [hdItem], link)
  }
  assert.deepEqual(requested, [
    'https://fb.watch/qDNVBPNpKj/',
    'https://www.facebook.com/share/v/1GdMNgXLSG/',
    'https://www.facebook.com/share/r/1Y37zYXLwJ/',
  ])
})

test('a share link that stays on the login page, or a login redirect, is reported as private or removed', async (t) => {
  let finalUrl = null
  mockRelay(t, (target) => ({ finalUrl: finalUrl ?? target.href, text: '<html>You must log in to continue.</html>' }))
  await assert.rejects(extractFacebook(new URL('https://www.facebook.com/share/r/15JaCNTNva/')), /private, removed/)
  finalUrl = 'https://www.facebook.com/login/?next=x'
  await assert.rejects(extractFacebook(new URL(`https://www.facebook.com/reel/${videoId}`)), /private, removed/)
  finalUrl = 'https://www.facebook.com/watch/'
  await assert.rejects(extractFacebook(new URL('https://fb.watch/deadlink00/')), /private, removed/)
})

test('a video id the page does not hold is reported as private or removed', async (t) => {
  mockRelay(t, () => ({ text: videoPage('999') }))
  await assert.rejects(extractFacebook(new URL(`https://www.facebook.com/reel/${videoId}`)), /private, removed/)
})

test('photo links return the full-size photo, not its neighbours', async (t) => {
  const requested = mockRelay(t, () => ({
    text: page({ currMedia: photo('555'), nextMedia: { edges: [{ node: { ...photo('556'), viewer_image: { uri: thumb, width: 4000, height: 4000 } } }] } }),
  }))
  const forms = [
    'https://www.facebook.com/photo/?fbid=555&set=a.1',
    'https://m.facebook.com/photo.php?fbid=555',
    'https://www.facebook.com/Meta/photos/a.228838066472078/555/',
  ]
  for (const link of forms) {
    assert.deepEqual(await extractFacebook(new URL(link)), [
      { type: 'image', url: photoFull, preview: photoSmall, width: 1080, height: 1440, ext: 'jpg' },
    ], link)
  }
  assert.equal(requested[1], 'https://www.facebook.com/photo.php?fbid=555')
})

test('a post returns its photos and videos in order, reading each album video from its own page', async (t) => {
  const album = {
    attachments: [{
      media: { __typename: 'Photo', id: '1' },
      styles: { attachment: { mediaset_token: 'pcb.9', all_subattachments: { count: 2, nodes: [
        { media: photo('1') },
        { media: { __typename: 'Video', id: videoId, image: { uri: thumb, width: 1080, height: 1350 } } },
      ] } } },
    }],
  }
  const recent = { profile_logged_out_permalink_cards: [{ recent_posts: [{ attachments: [{ media: video('777') }] }] }] }
  const requested = mockRelay(t, (target) => ({
    text: target.pathname === '/watch/' ? videoPage(videoId, { preferred_thumbnail: null }) : page({ node_v2: album }, recent),
  }))
  const forms = [
    'https://www.facebook.com/Meta/posts/pfbid02K7Ayt8JWByR8Gh2cKACaNeq42W3puGarK9wLrcyvj2YDYkmrD3YtrkPTdRpm5aJSl',
    'https://www.facebook.com/permalink.php?story_fbid=1165285242827351&id=100080376596424',
    'https://m.facebook.com/story.php?story_fbid=1165285242827351&id=100080376596424',
    'https://www.facebook.com/share/p/C3DxyLM3Bf8R8a3u/',
  ]
  for (const link of forms) {
    const items = await extractFacebook(new URL(link))
    assert.deepEqual(items, [
      { type: 'image', url: photoFull, preview: photoSmall, width: 1080, height: 1440, ext: 'jpg' },
      hdItem,
    ], link)
  }
  assert.ok(requested.includes(`https://www.facebook.com/watch/?v=${videoId}`))
  assert.ok(!requested.some((target) => target.includes('777')))
})

test('a post with more than five items reads the full album page', async (t) => {
  const shown = [1, 2, 3, 4, 5].map((n) => ({ media: photo(String(n)) }))
  const story = { attachments: [{ styles: { attachment: { mediaset_token: 'pcb.42', all_subattachments: { count: 7, nodes: shown } } } }] }
  const all = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ node: { __typename: 'Photo', id: String(n), image: { uri: `${photoFull}&n=${n}`, width: 1080, height: 1440 } } }))
  const requested = mockRelay(t, (target) => ({
    text: target.pathname === '/media/set/' ? page({ album: { media: { edges: all } } }) : page({ node_v2: story }),
  }))
  const items = await extractFacebook(new URL('https://www.facebook.com/Meta/posts/42'))
  assert.deepEqual(items.map((item) => item.url), all.map(({ node }) => node.image.uri))
  assert.equal(requested[1], 'https://www.facebook.com/media/set/?set=pcb.42')
})

test('a single-photo post uses its photo_image when viewer_image has no address', async (t) => {
  const cover = { __typename: 'Photo', id: '8', viewer_image: { width: 3366, height: 1246 }, photo_image: { uri: photoFull, width: 3366, height: 1246 } }
  mockRelay(t, () => ({ text: page({ node_v2: { attachments: [{ media: { __typename: 'Photo', id: '8' }, styles: { attachment: { media: cover } } }] } }) }))
  assert.deepEqual(await extractFacebook(new URL('https://www.facebook.com/Meta/posts/8')), [
    { type: 'image', url: photoFull, preview: photoFull, width: 3366, height: 1246, ext: 'jpg' },
  ])
})

test('a text-only post has nothing to download, and a missing post is reported', async (t) => {
  let text = page({ node_v2: { attachments: [] } })
  mockRelay(t, () => ({ text }))
  assert.deepEqual(await extractFacebook(new URL('https://www.facebook.com/Meta/posts/1')), [])
  text = page({ login_data: {} })
  await assert.rejects(extractFacebook(new URL('https://www.facebook.com/Meta/posts/1')), /private, removed/)
})

test('HTTP errors from Facebook become plain messages', async (t) => {
  let status = 404
  mockRelay(t, () => ({ status }))
  const link = new URL(`https://www.facebook.com/reel/${videoId}`)
  await assert.rejects(extractFacebook(link), /doesn't exist/)
  status = 429
  await assert.rejects(extractFacebook(link), /limiting requests/)
})

test('links that are not one video, photo or post are refused before any request', async (t) => {
  const requested = mockRelay(t, () => ({}))
  for (const link of ['https://www.facebook.com/Meta', 'https://www.facebook.com/Meta/videos/', 'https://www.facebook.com/watch/']) {
    await assert.rejects(extractFacebook(new URL(link)), /copy its link/, link)
  }
  assert.deepEqual(requested, [])
})
