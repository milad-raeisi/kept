import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' })
after(() => vite.close())
const { extractTikTok } = await vite.ssrLoadModule('/src/lib/extractors/tiktok.ts')
const { ExtractError } = await vite.ssrLoadModule('/src/lib/relay.ts')

const id = '7650013911164488991'
const photoId = '7145516894085451054'
const file = (name) => `https://v16-webapp-prime.tiktok.com/video/tos/alisg/${name}/?expire=1&tk=tt_chain_token`
const cover = 'https://p16-common-sign.tiktokcdn.com/tos-useast8-p-0068/cover~tplv-tiktokx-origin.image?x-expires=1'
const photo = (name) =>
  `https://p16-common-sign.tiktokcdn.com/tos-maliva-i-photomode-us/${name}~tplv-photomode-image.jpeg?x-expires=1`

const variant = (codec, width, height, bitrate) => ({
  CodecType: codec,
  Bitrate: bitrate,
  PlayAddr: {
    Width: width,
    Height: height,
    UrlKey: `v15044_${codec}_${height}p_${bitrate}`,
    UrlList: [file(`${codec}-${height}`), `https://www.tiktok.com/aweme/v1/play/?item_id=${id}`],
  },
})

const video = (bitrateInfo) => ({
  id,
  video: {
    width: 720,
    height: 1280,
    cover,
    originCover: cover,
    playAddr: file('h264-1280'),
    downloadAddr: file('watermarked'),
    PlayAddrStruct: variant('h264', 720, 1280, 2361825).PlayAddr,
    bitrateInfo,
  },
})

const nbaVideo = video([
  variant('h264', 720, 1280, 2361825),
  variant('h265_hvc1', 1080, 1920, 2051017),
  variant('h264', 576, 1024, 897572),
])

const slideshow = {
  id: photoId,
  video: { width: 0, height: 0, cover: photo('cover'), playAddr: '' },
  imagePost: {
    images: ['first', 'second', 'third'].map((name, index) => ({
      imageURL: { urlList: [photo(name), photo(name).replace('p16-', 'p19-')] },
      imageWidth: 1080,
      imageHeight: 1100 + index,
    })),
  },
}

function page(detail) {
  const data = { __DEFAULT_SCOPE__: { 'webapp.app-context': {}, ...(detail && { 'webapp.video-detail': detail }) } }
  return `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(data)}</script></html>`
}
const found = (item, statusCode = 0) => page({ statusCode, statusMsg: '', itemInfo: { itemStruct: item } })
const refused = (statusCode) => page({ statusCode, statusMsg: 'item unavailable' })

/** Stands in for the relay's /page route. `routes` maps a page URL to [the URL it lands on, its HTML]. */
function mockRelay(t, routes) {
  const requested = []
  t.mock.method(globalThis, 'fetch', async (input) => {
    const target = new URL(input).searchParams.get('url')
    requested.push(target)
    const [finalUrl, html] = routes[target] ?? [target, page(null)]
    return new Response(html, { headers: { 'X-Final-Url': finalUrl } })
  })
  return requested
}

const videoPage = (user = 'nba', postId = id) => `https://www.tiktok.com/@${user}/video/${postId}`

test('a shared video link returns the sharpest H.264 file, not the watermarked download', async (t) => {
  const requested = mockRelay(t, { [videoPage()]: [videoPage(), found(nbaVideo)] })
  const items = await extractTikTok(new URL(`${videoPage()}?is_from_webapp=1&sender_device=pc`))
  assert.deepEqual(requested, [videoPage()])
  assert.deepEqual(items, [{
    type: 'video',
    url: file('h264-1280'),
    preview: cover,
    width: 720,
    height: 1280,
    ext: 'mp4',
    relayPath: `/tiktok?id=${id}&key=v15044_h264_1280p_2361825`,
    relayOnly: true,
  }])
})

test('another codec is used only when TikTok offers no H.264 file', async (t) => {
  const hevcOnly = video([variant('bytevc2', 1080, 1920, 900000), variant('bytevc1', 720, 1280, 1175403)])
  mockRelay(t, { [videoPage()]: [videoPage(), found(hevcOnly)] })
  const [item] = await extractTikTok(new URL(videoPage()))
  assert.equal(item.url, file('bytevc1-1280'))
  assert.equal(item.relayPath, `/tiktok?id=${id}&key=v15044_bytevc1_1280p_1175403`)
})

test('a post without a file list falls back to its play address', async (t) => {
  const plain = { id, video: { width: 576, height: 1024, cover, playAddr: file('play') } }
  mockRelay(t, { [videoPage()]: [videoPage(), found(plain)] })
  const [item] = await extractTikTok(new URL(videoPage()))
  assert.equal(item.url, file('play'))
  assert.equal(item.relayPath, `/tiktok?id=${id}`)
  assert.deepEqual([item.width, item.height], [576, 1024])
})

test('a photo link returns every slide in order, read from the video page', async (t) => {
  const requested = mockRelay(t, {
    [videoPage('annalaura_art', photoId)]: [videoPage('annalaura_art', photoId), found(slideshow)],
  })
  const items = await extractTikTok(new URL(`https://www.tiktok.com/@annalaura_art/photo/${photoId}?lang=en`))
  assert.deepEqual(requested, [videoPage('annalaura_art', photoId)])
  assert.deepEqual(items.map((item) => [item.type, item.url, item.preview, item.ext, item.width, item.height]), [
    ['image', photo('first'), photo('first'), 'jpeg', 1080, 1100],
    ['image', photo('second'), photo('second'), 'jpeg', 1080, 1101],
    ['image', photo('third'), photo('third'), 'jpeg', 1080, 1102],
  ])
})

test('m.tiktok.com links are read from the www video page', async (t) => {
  const requested = mockRelay(t, {
    [videoPage('')]: [videoPage(''), found(nbaVideo)],
    [videoPage()]: [videoPage(), found(nbaVideo)],
  })
  await extractTikTok(new URL(`https://m.tiktok.com/v/${id}.html?u_code=abc`))
  await extractTikTok(new URL(`https://m.tiktok.com/@nba/video/${id}`))
  assert.deepEqual(requested, [videoPage(''), videoPage()])
})

for (const short of ['https://vm.tiktok.com/ZMh3kTq9x/', 'https://vt.tiktok.com/ZSABCdef1/', 'https://www.tiktok.com/t/ZT2xDNoyb/']) {
  test(`a short link (${new URL(short).hostname}${new URL(short).pathname.startsWith('/t/') ? '/t/' : ''}) is followed once and its landing page reused`, async (t) => {
    const requested = mockRelay(t, { [short]: [`${videoPage()}?_r=1&_t=8abc`, found(nbaVideo)] })
    const items = await extractTikTok(new URL(`${short.replace('https:', 'http:')}?share_app_id=1233`))
    assert.deepEqual(requested, [short])
    assert.equal(items[0].url, file('h264-1280'))
  })
}

test('a short link to a photo post reads the post from its video page', async (t) => {
  const short = 'https://vm.tiktok.com/ZMphoto12/'
  const requested = mockRelay(t, {
    [short]: [`https://www.tiktok.com/@annalaura_art/photo/${photoId}?_r=1`, page(null)],
    [videoPage('annalaura_art', photoId)]: [videoPage('annalaura_art', photoId), found(slideshow)],
  })
  const items = await extractTikTok(new URL(short))
  assert.deepEqual(requested, [short, videoPage('annalaura_art', photoId)])
  assert.equal(items.length, 3)
})

test('a short link that lands on the home page is reported as broken', async (t) => {
  mockRelay(t, { 'https://vm.tiktok.com/ZTR45GpSF/': ['https://www.tiktok.com/?_r=1', '<html></html>'] })
  await assert.rejects(extractTikTok(new URL('https://vm.tiktok.com/ZTR45GpSF/')), /broken or has expired/)
})

test('private, removed and region-blocked posts get plain messages', async (t) => {
  const cases = [
    [10216, /private/],
    [10240, /private/],
    [10204, /doesn't exist or isn't public/],
    [10241, /doesn't exist or isn't public/],
    [10231, /region/],
    [10213, /signed-in adults/],
  ]
  for (const [status, message] of cases) {
    mockRelay(t, { [videoPage()]: [videoPage(), refused(status)] })
    await assert.rejects(extractTikTok(new URL(videoPage())), (error) => {
      assert.ok(error instanceof ExtractError, `status ${status} should be an ExtractError`)
      assert.match(error.message, message)
      return true
    })
    t.mock.restoreAll()
  }
})

test('a post behind a content warning still downloads', async (t) => {
  mockRelay(t, { [videoPage()]: [videoPage(), found(nbaVideo, 10229)] })
  assert.equal((await extractTikTok(new URL(videoPage()))).length, 1)
})

test("TikTok's bot check page asks the user to wait", async (t) => {
  const challenge = '<body>Please wait... <p id="wci" class="_wafchallengeid"></p></body>'
  mockRelay(t, { [videoPage()]: [videoPage(), challenge] })
  await assert.rejects(extractTikTok(new URL(videoPage())), /Wait a minute/)
})

test('a page about another post is not trusted', async (t) => {
  mockRelay(t, { [videoPage()]: [videoPage(), found({ ...nbaVideo, id: '1' })] })
  await assert.rejects(extractTikTok(new URL(videoPage())), /doesn't exist or isn't public/)
})

test('links that are not a post are refused without asking the relay', async (t) => {
  const requested = mockRelay(t, {})
  for (const link of ['https://www.tiktok.com/@nba', 'https://www.tiktok.com/explore', 'https://www.tiktok.com/t/']) {
    await assert.rejects(extractTikTok(new URL(link)), /copy its link/)
  }
  assert.deepEqual(requested, [])
})

const music = (mime) => `https://sf16-ies-music-sg.tiktokcdn.com/obj/tos-alisg-ve-2774/song?mime_type=${mime}`
const musicCover = 'https://p16-sign-sg.tiktokcdn.com/aweme/720x720/music-cover.jpeg'

test("a slideshow brings its music too, as a sound file named by TikTok's mime type", async (t) => {
  for (const [mime, ext] of [['audio_mpeg', 'mp3'], ['audio_mp4', 'm4a']]) {
    const withMusic = { ...slideshow, music: { playUrl: music(mime), coverLarge: musicCover } }
    mockRelay(t, { [videoPage('annalaura_art', photoId)]: [videoPage('annalaura_art', photoId), found(withMusic)] })
    const items = await extractTikTok(new URL(`https://www.tiktok.com/@annalaura_art/photo/${photoId}`))
    assert.deepEqual(items.map((item) => item.type), ['image', 'image', 'image', 'audio'])
    assert.deepEqual(items.at(-1), { type: 'audio', url: music(mime), preview: musicCover, width: null, height: null, ext })
  }
})

const audioTrack = (bitrate) => ({
  Bitrate: bitrate,
  UrlList: { MainUrl: file(`media-audio-und-mp4a-${bitrate}`), BackupUrl: file(`backup-audio-${bitrate}`) },
})
const nbaWithSound = { ...nbaVideo, video: { ...nbaVideo.video, bitrateAudioInfo: [audioTrack(65455), audioTrack(97256)] } }

/** Pretends to be a browser whose <video> can play HEVC, or not. */
function browser(t, playsHevc) {
  const video = { canPlayType: (type) => (playsHevc && type.includes('hvc1') ? 'maybe' : '') }
  globalThis.document = { createElement: () => video }
  t.after(() => delete globalThis.document)
}

test("a video carries TikTok's separate sound track, read through the relay with the page's cookie", async (t) => {
  browser(t, false)
  mockRelay(t, { [videoPage()]: [videoPage(), found(nbaWithSound)] })
  const [item] = await extractTikTok(new URL(videoPage()))
  assert.equal(item.url, file('h264-1280'))
  assert.deepEqual(item.audio, { url: file('media-audio-und-mp4a-97256'), relayPath: `/tiktok?id=${id}&audio=1` })
  // This browser can't play HEVC, so the 1080p picture isn't offered.
  assert.equal(item.hd, undefined)
})

test('where HEVC plays, the 1080p HEVC picture is merged with the sound', async (t) => {
  browser(t, true)
  mockRelay(t, { [videoPage()]: [videoPage(), found(nbaWithSound)] })
  const [item] = await extractTikTok(new URL(videoPage()))
  assert.deepEqual(item.hd, {
    url: file('h265_hvc1-1920'),
    relayPath: `/tiktok?id=${id}&key=v15044_h265_hvc1_1920p_2051017`,
    width: 1080,
    height: 1920,
  })
  // The single file with sound stays the H.264 one: hvc1 files are picture only.
  assert.equal(item.url, file('h264-1280'))
})

test('an hvc1 file is never the single file with sound, and www.tiktok.com file links are never used', async (t) => {
  const pictureOnly = variant('h265_hvc1', 1080, 1920, 2051017)
  const wwwOnly = { ...variant('bytevc1', 720, 1280, 1175403), PlayAddr: { ...variant('bytevc1', 720, 1280, 1175403).PlayAddr, UrlList: [`https://www.tiktok.com/aweme/v1/play/?item_id=${id}`] } }
  const odd = { ...video([pictureOnly, wwwOnly]), video: { ...video([]).video, bitrateInfo: [pictureOnly, wwwOnly], PlayAddrStruct: undefined } }
  mockRelay(t, { [videoPage()]: [videoPage(), found(odd)] })
  const [item] = await extractTikTok(new URL(videoPage()))
  // Neither file qualifies, so the post's own play address is used.
  assert.equal(item.url, file('h264-1280'))
  assert.equal(item.relayPath, `/tiktok?id=${id}`)
})
