import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import vm from 'node:vm'
import { createServer } from 'vite'

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' })
after(() => vite.close())
const { extractYouTube, youtubeVideoId } = await vite.ssrLoadModule('/src/lib/extractors/youtube.ts')

const id = 'dQw4w9WgXcQ'
const stream = (itag) =>
  `https://rr1---sn-test.googlevideo.com/videoplayback?expire=1&ip=203.0.113.7&itag=${itag}&source=youtube&sig=AB`
const muxed360 = { itag: 18, url: stream(18), mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', width: 640, height: 360 }
const playable = (formats = [muxed360]) => ({
  playabilityStatus: { status: 'OK' },
  videoDetails: { videoId: id, isLiveContent: false },
  streamingData: {
    formats,
    adaptiveFormats: [{ itag: 137, url: stream(137), mimeType: 'video/mp4; codecs="avc1.640028"', width: 1920, height: 1080 }],
  },
})

/**
 * Stands in for the browser: the sandboxed frame's own script runs in a fresh
 * context, and its fetch is the mocked one. `answers` are the player API's
 * replies, in order (the last one repeats).
 */
/** What the iPhone Studio app client (asked for the separate HD files) is told; by default, nothing. */
let hdAnswer = null
const NO_HD = { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in' } }

function mockYouTube(t, ...answers) {
  const requests = []
  const hdRequests = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const body = JSON.parse(init.body)
    if (body.context.client.clientName === 'IOS_PRODUCER') {
      hdRequests.push({ url: String(input), init, body })
      return new Response(JSON.stringify(hdAnswer ?? NO_HD), { headers: { 'Content-Type': 'application/json' } })
    }
    requests.push({ url: String(input), init, body })
    const answer = answers[Math.min(requests.length, answers.length) - 1]
    if (answer instanceof Error) throw answer
    if (answer instanceof Response) return answer
    return new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } })
  })
  const frames = []
  globalThis.document = {
    createElement: () => ({
      attributes: {},
      listeners: {},
      setAttribute(name, value) { this.attributes[name] = value },
      addEventListener(type, listener) { this.listeners[type] = listener },
      remove() { this.removed = true },
    }),
    body: {
      append(frame) {
        frames.push(frame)
        const script = frame.srcdoc.match(/^<script>([\s\S]*)<\/script>$/)[1]
        const context = vm.createContext({ fetch: (...args) => globalThis.fetch(...args) })
        vm.runInContext(script, context)
        frame.contentWindow = { postMessage: (data, _target, ports) => context.onmessage({ data, ports }) }
        setTimeout(() => frame.listeners.load())
      },
    },
  }
  t.after(() => {
    delete globalThis.document
    hdAnswer = null
  })
  return { requests, frames, hdRequests }
}

const link = (href) => new URL(href)

test('every common link form leads to the same video id', () => {
  for (const href of [
    `https://www.youtube.com/watch?v=${id}&t=42s&list=PL123&si=abc`,
    `https://youtube.com/watch?feature=share&v=${id}`,
    `https://youtu.be/${id}?si=abc`,
    `https://www.youtube.com/shorts/${id}?feature=share`,
    `https://m.youtube.com/watch?v=${id}&pp=xyz`,
    `https://music.youtube.com/watch?v=${id}&list=RDAMVM`,
    `https://www.youtube.com/live/${id}?si=abc`,
    `https://www.youtube.com/embed/${id}?start=10`,
    `https://www.youtube-nocookie.com/embed/${id}`,
  ]) {
    assert.equal(youtubeVideoId(link(href)), id, href)
  }
})

test('links that are not one video are refused before asking YouTube', async (t) => {
  const { requests } = mockYouTube(t, playable())
  for (const href of [
    'https://www.youtube.com/@RickAstleyYT',
    'https://www.youtube.com/playlist?list=PL123',
    'https://www.youtube.com/clip/UgkxU2HSeGL_NvmDJ-nQJrlLwllwMDBdGZFs',
    'https://www.youtube.com/watch?v=tooShort',
  ]) {
    await assert.rejects(extractYouTube(link(href)), /copy its link/, href)
  }
  assert.equal(requests.length, 0)
})

test('a public video gives its one file with sound, named for download, with a readable thumbnail', async (t) => {
  const { frames } = mockYouTube(t, playable())
  const items = await extractYouTube(link(`https://youtu.be/${id}`))
  assert.deepEqual(items, [{
    type: 'video',
    url: `${stream(18)}&title=youtube-${id}-1`,
    preview: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    width: 640,
    height: 360,
    ext: 'mp4',
    // Saving and sharing go through the relay, which asks YouTube itself.
    relayPath: `/youtube?v=${id}`,
  }])
  // One frame per client asked (the Android app, and the iPhone Studio app for HD).
  assert.equal(frames.length, 2)
  assert.ok(frames.every((frame) => frame.attributes.sandbox === 'allow-scripts' && frame.removed))
})

test('the player request is a CORS-simple POST in the Android app context', async (t) => {
  const { requests } = mockYouTube(t, playable())
  await extractYouTube(link(`https://www.youtube.com/shorts/${id}`))
  const [{ url, init, body }] = requests
  assert.equal(url, 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false')
  assert.equal(init.method, 'POST')
  assert.equal(init.headers, undefined)
  assert.equal(typeof init.body, 'string')
  assert.equal(init.credentials, 'omit')
  assert.equal(body.videoId, id)
  assert.equal(body.context.client.clientName, 'ANDROID')
})

test('the largest direct file with sound wins; scrambled and picture-only files are skipped', async (t) => {
  const hd = { itag: 22, url: stream(22), mimeType: 'video/mp4; codecs="avc1.64001F, mp4a.40.2"', width: 1280, height: 720 }
  const scrambled = { itag: 37, signatureCipher: 's=x&url=y', mimeType: 'video/mp4', width: 1920, height: 1080 }
  mockYouTube(t, playable([muxed360, scrambled, hd]))
  const [item] = await extractYouTube(link(`https://www.youtube.com/watch?v=${id}`))
  assert.equal(item.url, `${stream(22)}&title=youtube-${id}-1`)
  assert.equal(item.width, 1280)
})

test('a Short keeps its portrait size, and the extension follows the file type', async (t) => {
  mockYouTube(t, playable([{ ...muxed360, mimeType: 'video/webm; codecs="vp8, vorbis"', width: 202, height: 360 }]))
  const [item] = await extractYouTube(link(`https://www.youtube.com/shorts/${id}`))
  assert.deepEqual([item.width, item.height, item.ext], [202, 360, 'webm'])
})

test('asks again when YouTube leaves the file with sound out of an answer', async (t) => {
  const { requests } = mockYouTube(t, playable([]), playable())
  const [item] = await extractYouTube(link(`https://www.youtube.com/watch?v=${id}`))
  assert.equal(requests.length, 2)
  assert.equal(item.width, 640)
})

test('gives up with a plain message when the file with sound never comes', async (t) => {
  const { requests } = mockYouTube(t, playable([]))
  await assert.rejects(extractYouTube(link(`https://www.youtube.com/watch?v=${id}`)), /both picture and sound/)
  assert.equal(requests.length, 4)
})

test('videos YouTube will not play get a plain reason', async (t) => {
  const cases = [
    [{ status: 'LOGIN_REQUIRED', reason: 'This video is private' }, {}, /is private/],
    [{ status: 'LOGIN_REQUIRED', reason: 'This video may be inappropriate for some users.' }, {}, /age-restricted/],
    [{ status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' }, {}, /age-restricted/],
    [{ status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' }, {}, /aren't a bot/],
    [{ status: 'OK' }, { isLive: true, isLiveContent: true }, /live stream/],
    [{ status: 'UNPLAYABLE', reason: 'This live stream recording is not available.' }, { isLiveContent: true }, /live stream/],
    [{ status: 'LIVE_STREAM_OFFLINE', reason: 'Premieres in 2 hours' }, { isUpcoming: true }, /hasn't started/],
    [{ status: 'ERROR', reason: 'This video is unavailable' }, undefined, /doesn't exist/],
    [{ status: 'ERROR', reason: "This video has been removed for violating YouTube's policy on hate speech. Learn more about combating hate speech in your country." }, undefined, /removed/],
    [{ status: 'LOGIN_REQUIRED', reason: 'Sign in to watch this video' }, {}, /wants a sign-in/],
    [{ status: 'UNPLAYABLE', reason: 'The uploader has not made this video available in your country' }, {}, /your country/],
    [{ status: 'UNPLAYABLE', reason: 'Join this channel to get access to members-only content like this video.' }, {}, /members/],
    [{ status: 'UNPLAYABLE', reason: 'This video is not available' }, {}, /outside its own apps/],
  ]
  for (const [playabilityStatus, videoDetails, message] of cases) {
    await t.test(playabilityStatus.reason ?? 'live now', async (t) => {
      mockYouTube(t, { playabilityStatus, videoDetails, streamingData: { formats: [muxed360] } })
      await assert.rejects(extractYouTube(link(`https://youtu.be/${id}`)), message)
    })
  }
})

test('rate limits, refusals and network errors become plain messages', async (t) => {
  for (const [answer, message] of [
    [new Response('', { status: 429 }), /limiting requests/],
    [new Response('<html>Sorry</html>', { status: 403 }), /refused/],
    [new TypeError('Failed to fetch'), /Could not reach YouTube/],
  ]) {
    await t.test(String(message), async (t) => {
      mockYouTube(t, answer)
      await assert.rejects(extractYouTube(link(`https://youtu.be/${id}`)), message)
    })
  }
})

test('cancelling stops the request and removes the frame', async (t) => {
  const { frames } = mockYouTube(t, playable())
  const controller = new AbortController()
  const pending = extractYouTube(link(`https://youtu.be/${id}`), controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(frames[0].removed, true)
})

const adaptive = (itag, mimeType, fields = {}) => ({ itag, url: stream(itag), mimeType, approxDurationMs: '212000', bitrate: itag * 1000, ...fields })
const hdPlayer = (videoId = id) => ({
  playabilityStatus: { status: 'OK' },
  videoDetails: { videoId, lengthSeconds: '212' },
  streamingData: {
    adaptiveFormats: [
      adaptive(136, 'video/mp4; codecs="avc1.4d401f"', { width: 1280, height: 720 }),
      adaptive(137, 'video/mp4; codecs="avc1.640028"', { width: 1920, height: 1080 }),
      adaptive(313, 'video/webm; codecs="vp9"', { width: 3840, height: 2160 }),
      adaptive(264, 'video/mp4; codecs="avc1.640032"', { width: 2560, height: 1440, type: 'FORMAT_STREAM_TYPE_OTF' }),
      adaptive(266, 'video/mp4; codecs="avc1.640033"', { width: 3840, height: 2160, approxDurationMs: '9000' }),
      adaptive(139, 'audio/mp4; codecs="mp4a.40.5"'),
      adaptive(140, 'audio/mp4; codecs="mp4a.40.2"', { audioTrack: { displayName: 'English original', audioIsDefault: true } }),
      adaptive(141, 'audio/mp4; codecs="mp4a.40.2"', { audioTrack: { displayName: 'Spanish', audioIsDefault: false } }),
      adaptive(150, 'audio/mp4; codecs="mp4a.40.2"', { isDrc: true, audioTrack: { displayName: 'English original', audioIsDefault: true } }),
      { itag: 399, signatureCipher: 's=AB&url=x', mimeType: 'video/mp4; codecs="av01.0.08M.08"', width: 1920, height: 1080 },
    ],
  },
})

test('the sharpest H.264 picture and the original AAC sound are offered, to merge through the relay', async (t) => {
  hdAnswer = hdPlayer()
  const { hdRequests } = mockYouTube(t, playable())
  const [item] = await extractYouTube(link(`https://youtu.be/${id}`))
  assert.equal(item.url.split('&title=')[0], stream(18))
  assert.equal(item.relayPath, `/youtube?v=${id}`)
  // Not the VP9, the live-style (OTF) or the damaged file; the original, unlevelled sound.
  assert.deepEqual(item.hd, { url: stream(137), relayPath: `/youtube?v=${id}&itag=137`, width: 1920, height: 1080 })
  assert.deepEqual(item.audio, { url: stream(140), relayPath: `/youtube?v=${id}&itag=140` })
  assert.equal(hdRequests[0].body.context.client.clientName, 'IOS_PRODUCER')
  assert.equal(hdRequests[0].body.videoId, id)
})

test("when the Android app gets the bot check, the separate files are still saved", async (t) => {
  hdAnswer = hdPlayer()
  mockYouTube(t, { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: "Sign in to confirm you're not a bot" } })
  const [item] = await extractYouTube(link(`https://youtu.be/${id}`))
  assert.equal(item.url.split('&title=')[0], stream(137))
  assert.equal(item.relayPath, `/youtube?v=${id}&itag=137`)
  assert.equal(item.hd.relayPath, `/youtube?v=${id}&itag=137`)
  assert.equal(item.audio.relayPath, `/youtube?v=${id}&itag=140`)
})

test('separate files are ignored when the answer is about another video, or when they are not sharper', async (t) => {
  hdAnswer = hdPlayer('xxxxxxxxxxx')
  mockYouTube(t, playable())
  const [other] = await extractYouTube(link(`https://youtu.be/${id}`))
  assert.equal(other.hd, undefined)
  assert.equal(other.audio, undefined)

  const small = hdPlayer()
  small.streamingData.adaptiveFormats = small.streamingData.adaptiveFormats.filter((format) => [140].includes(format.itag) || format.height === 360)
  small.streamingData.adaptiveFormats.push(adaptive(134, 'video/mp4; codecs="avc1.4d401e"', { width: 640, height: 360 }))
  hdAnswer = small
  mockYouTube(t, playable())
  const [same] = await extractYouTube(link(`https://youtu.be/${id}`))
  assert.equal(same.hd, undefined)
  assert.equal(same.audio.relayPath, `/youtube?v=${id}&itag=140`)
})

test('a private video is still refused even if the other client answers', async (t) => {
  hdAnswer = hdPlayer()
  mockYouTube(t, { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'This video is private' } })
  await assert.rejects(extractYouTube(link(`https://youtu.be/${id}`)), /private/)
})
