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

// The DASH manifest as Facebook ships it: one whole file per <Representation>, & escaped as &amp;.
const dashFile = (name) => `https://video.fxyz1-1.fna.fbcdn.net/o1/v/t2/f2/m69/${name}.mp4?_nc_cat=1&oh=00_x`
const videoRep = (name, codecs, width, height, bandwidth) =>
  `<Representation id="${name}v" codecs="${codecs}" width="${width}" height="${height}" bandwidth="${bandwidth}" FBQualityLabel="${Math.min(width, height)}p"><BaseURL>${dashFile(name).replace(/&/g, '&amp;')}</BaseURL><SegmentBase indexRange="900-2000"/></Representation>`
const audioRep = (name, bandwidth) =>
  `<Representation id="${name}a" mimeType="audio/mp4" codecs="mp4a.40.5" bandwidth="${bandwidth}"><BaseURL>${dashFile(name).replace(/&/g, '&amp;')}</BaseURL></Representation>`
const dashXml = (...videos) =>
  `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><AdaptationSet segmentAlignment="true">${videos.join('')}</AdaptationSet><AdaptationSet>${audioRep('audio_64', 64000)}${audioRep('audio_128', 128000)}</AdaptationSet></Period></MPD>`
const vp9_1080 = videoRep('vp9_1080', 'vp09.00.40.08', 1080, 1920, 2400000)
const h264_720 = videoRep('h264_720', 'avc1.64001F', 720, 1280, 1500000)
const h264_1080 = videoRep('h264_1080', 'avc1.640028', 1080, 1920, 3000000)
const streamOnly = (manifest) => ({ videoDeliveryLegacyFields: { browser_native_hd_url: null, browser_native_sd_url: null, dash_manifest_xml_string: manifest } })

/** A browser whose <video> plays the codecs `plays` accepts. */
function browser(t, plays) {
  const element = { canPlayType: (type) => (plays(type) ? 'probably' : '') }
  globalThis.document = { createElement: () => element }
  t.after(() => delete globalThis.document)
}

test('a video without a single MP4 is saved from its DASH picture and sound, merged', async (t) => {
  mockRelay(t, () => ({ text: videoPage(videoId, streamOnly(dashXml(vp9_1080, h264_720))) }))
  const [item] = await extractFacebook(new URL(`https://www.facebook.com/reel/${videoId}`))
  // Outside a browser only H.264 is known to play, so the VP9 1080p picture is passed over.
  assert.deepEqual(item, {
    type: 'video',
    url: dashFile('h264_720'),
    preview: thumb,
    width: 720,
    height: 1280,
    ext: 'mp4',
    audio: { url: dashFile('audio_128') },
    hd: { url: dashFile('h264_720'), width: 720, height: 1280 },
  })
})

test('a browser that plays VP9 gets the sharper VP9 picture; H.264 wins a tie', async (t) => {
  browser(t, (type) => type.includes('vp09'))
  let manifest = dashXml(h264_720, vp9_1080)
  mockRelay(t, () => ({ text: videoPage(videoId, streamOnly(manifest)) }))
  const link = new URL(`https://www.facebook.com/reel/${videoId}`)
  let [item] = await extractFacebook(link)
  assert.equal(item.hd.url, dashFile('vp9_1080'))
  assert.equal(item.url, dashFile('vp9_1080'))
  manifest = dashXml(vp9_1080, h264_1080)
  ;[item] = await extractFacebook(link)
  assert.equal(item.hd.url, dashFile('h264_1080'))
})

test('next to the MP4, the DASH sound is offered, and the DASH picture only when it is sharper', async (t) => {
  let manifest = dashXml(h264_1080, h264_720)
  mockRelay(t, () => ({ text: videoPage(videoId, { videoDeliveryLegacyFields: { browser_native_hd_url: hd, browser_native_sd_url: sd, dash_manifest_xml_string: manifest } }) }))
  const link = new URL(`https://www.facebook.com/reel/${videoId}`)
  assert.deepEqual(await extractFacebook(link), [{
    ...hdItem,
    audio: { url: dashFile('audio_128') },
    hd: { url: dashFile('h264_1080'), width: 1080, height: 1920 },
  }])
  // The MP4 is already 720p, so a 720p picture adds nothing.
  manifest = dashXml(h264_720)
  assert.deepEqual(await extractFacebook(link), [{ ...hdItem, audio: { url: dashFile('audio_128') } }])
})

test('the manifest is also read URL-encoded, from the newer delivery fields, or from another copy of the video', async (t) => {
  const encoded = encodeURIComponent(dashXml(h264_720)).replace(/%20/g, '+')
  const pages = {
    encoded: videoPage(videoId, streamOnly(encoded)),
    newer: videoPage(videoId, {
      videoDeliveryLegacyFields: null,
      videoDeliveryResponseFragment: { videoDeliveryResponseResult: { progressive_urls: [], dash_manifests: [{ manifest_xml: dashXml(h264_720) }] } },
    }),
    elsewhere: page(
      { video: { story: { attachments: [{ media: video(videoId) }] } } },
      { prefetch: { id: videoId, videoDeliveryLegacyFields: { dash_manifest_xml_string: dashXml(h264_720) } } },
    ),
  }
  let current = ''
  mockRelay(t, () => ({ text: pages[current] }))
  const link = new URL(`https://www.facebook.com/reel/${videoId}`)
  for (current of ['encoded', 'newer']) {
    const [item] = await extractFacebook(link)
    assert.equal(item.url, dashFile('h264_720'), current)
    assert.deepEqual(item.audio, { url: dashFile('audio_128') }, current)
  }
  current = 'elsewhere'
  assert.deepEqual(await extractFacebook(link), [{ ...hdItem, audio: { url: dashFile('audio_128') } }])
})

/** The start of an MP4: its ftyp (which lists "avc1" as a brand) and a sample description naming `format`. */
function mp4Head(format) {
  const box = (type, ...parts) => {
    const body = Buffer.concat(parts)
    const size = Buffer.alloc(4)
    size.writeUInt32BE(8 + body.length)
    return Buffer.concat([size, Buffer.from(type, 'latin1'), body])
  }
  const ftyp = box('ftyp', Buffer.from('isom\0\0\x02\0isomiso2avc1mp41', 'latin1'))
  const stsd = box('stsd', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), box(format, Buffer.alloc(78)))
  return new Uint8Array(Buffer.concat([ftyp, box('moov', box('trak', box('mdia', box('minf', box('stbl', stsd))))), Buffer.alloc(4096)]))
}

test("an HD file in a codec the browser can't play (AV1 on most iPhones) gives way to the SD file", async (t) => {
  let head = mp4Head('av01')
  const ranges = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const href = String(input)
    if (href.startsWith('https://video.')) {
      ranges.push([href, new Headers(init?.headers).get('Range')])
      return new Response(head, { status: 206 })
    }
    return new Response(videoPage(videoId), { headers: { 'X-Final-Url': new URL(href).searchParams.get('url') } })
  })
  const link = new URL(`https://www.facebook.com/reel/${videoId}`)
  let playsAv1 = false
  browser(t, (type) => !type.includes('av01') || playsAv1)

  assert.deepEqual(await extractFacebook(link), [{ ...hdItem, url: sd, width: 360, height: 640 }])
  // Only the HD file's first 64 KB is read; the SD file is used either way.
  assert.deepEqual(ranges, [[hd, 'bytes=0-65535']])

  playsAv1 = true
  assert.deepEqual(await extractFacebook(link), [hdItem])
  playsAv1 = false
  for (head of [mp4Head('avc1'), new Uint8Array(4096)]) {
    // H.264, or a header that doesn't say (the index is at the end): the HD file stays.
    assert.deepEqual(await extractFacebook(link), [hdItem])
  }
})

test('an age-restricted video says only signed-in adults can see it', async (t) => {
  mockRelay(t, () => ({ text: page({ initialRouteInfo: { route: { rootView: { props: { is_age_gated: true } } } } }) }))
  await assert.rejects(extractFacebook(new URL('https://www.facebook.com/watch/?v=1388064706077874')), /signed-in adults/)
})

test('embed links open the post they show', async (t) => {
  const requested = mockRelay(t, (target) => ({
    text: target.pathname.includes('/posts/') ? page({ node_v2: { attachments: [{ media: photo('1') }] } }) : videoPage(videoId),
  }))
  const videoLink = `https://www.facebook.com/Meta/videos/${videoId}/`
  assert.deepEqual(await extractFacebook(new URL(`https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(videoLink)}&show_text=0&width=560`)), [hdItem])
  assert.equal(requested.at(-1), videoLink)
  assert.deepEqual(await extractFacebook(new URL(`https://www.facebook.com/video/embed?video_id=${videoId}`)), [hdItem])
  assert.equal(requested.at(-1), `https://www.facebook.com/watch/?v=${videoId}`)
  const [photoItem] = await extractFacebook(new URL(`https://www.facebook.com/plugins/post.php?href=${encodeURIComponent('https://www.facebook.com/Meta/posts/42')}`))
  assert.equal(photoItem.url, photoFull)
  assert.equal(requested.at(-1), 'https://www.facebook.com/Meta/posts/42')

  // An embed of something that isn't on Facebook is refused before any request.
  const count = requested.length
  await assert.rejects(extractFacebook(new URL(`https://www.facebook.com/plugins/video.php?href=${encodeURIComponent('https://example.com/video/1')}`)), /copy its link/)
  assert.equal(requested.length, count)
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
