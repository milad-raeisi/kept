import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'
import { describe, makeMp4 } from './support/mp4.mjs'

process.env.VITE_RELAY_URL = 'https://relay.test'
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
after(() => vite.close())
const { loadFile, loadSound, saveSound, forgetFiles, progressOf, subscribeProgress } = await vite.ssrLoadModule('/src/lib/download.ts')

const single = await makeMp4({ frames: 10, audioFrames: 15 })
const pictureOnly = await makeMp4({ frames: 30 })
const soundOnly = await makeMp4({ audioFrames: 43 })

let ids = 0
function video(fields = {}) {
  const id = `reddit-test-${++ids}`
  return {
    id,
    filename: `${id}.mp4`,
    type: 'video',
    url: 'https://v.redd.it/x/single.mp4',
    preview: null,
    width: 640,
    height: 360,
    ext: 'mp4',
    ...fields,
  }
}

const merging = {
  hd: { url: 'https://v.redd.it/x/DASH_1080.mp4', width: 1920, height: 1080 },
  audio: { url: 'https://v.redd.it/x/DASH_AUDIO_128.mp4' },
}

/**
 * Serves `files` by URL. A value that is a function is called for each
 * request (to fail some of them). Returns the URLs asked for, in order.
 */
function serve(t, files) {
  const asked = []
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = String(input)
    asked.push(url)
    let file = files[url]
    if (typeof file === 'function') file = file()
    if (file instanceof Error) throw file
    if (typeof file === 'number') return new Response('nope', { status: file })
    if (!file) return new Response('missing', { status: 404 })
    return new Response(file, { headers: { 'Content-Length': String(file.size), 'Content-Type': 'video/mp4' } })
  })
  return asked
}

const viaRelay = (url) => `https://relay.test/media?url=${encodeURIComponent(url)}`

test('a sharper picture-only file is merged with the separate sound into one MP4', async (t) => {
  const asked = serve(t, { [merging.hd.url]: pictureOnly, [merging.audio.url]: soundOnly })
  const file = await loadFile(video(merging))
  assert.equal(file.type, 'video/mp4')
  assert.deepEqual((await describe(file)).map(({ kind, packets }) => [kind, packets]), [['audio', 43], ['video', 30]])
  assert.deepEqual(asked.sort(), [merging.hd.url, merging.audio.url].sort())
})

test('when merging fails, the single file with sound is saved instead', async (t) => {
  // The "sound" file holds only a picture, so there is nothing to merge.
  const asked = serve(t, { [merging.hd.url]: pictureOnly, [merging.audio.url]: pictureOnly, 'https://v.redd.it/x/single.mp4': single })
  t.mock.method(console, 'warn', () => {})
  const file = await loadFile(video(merging))
  assert.equal(file.size, single.size)
  assert.ok(asked.includes('https://v.redd.it/x/single.mp4'))
})

test('a refused direct file goes to the relay, which is retried after a server error', async (t) => {
  let relayCalls = 0
  const asked = serve(t, {
    'https://v.redd.it/x/single.mp4': new TypeError('Failed to fetch'),
    [viaRelay('https://v.redd.it/x/single.mp4')]: () => (++relayCalls === 1 ? 503 : single),
  })
  const file = await loadFile(video())
  assert.equal(file.size, single.size)
  // The direct link once (it isn't retried), the relay twice.
  assert.deepEqual(asked, ['https://v.redd.it/x/single.mp4', viaRelay('https://v.redd.it/x/single.mp4'), viaRelay('https://v.redd.it/x/single.mp4')])
})

test('a refusal from the relay is not retried', async (t) => {
  const asked = serve(t, { 'https://v.redd.it/x/single.mp4': 403, [viaRelay('https://v.redd.it/x/single.mp4')]: 404 })
  await assert.rejects(loadFile(video()), /HTTP 404/)
  assert.equal(asked.length, 2)
})

test("the sound comes from the platform's separate sound file when there is one", async (t) => {
  const asked = serve(t, { [merging.audio.url]: soundOnly })
  const item = video(merging)
  const sound = await loadSound(item)
  assert.equal(sound.name, `${item.id}.m4a`)
  assert.equal(sound.type, 'audio/mp4')
  assert.deepEqual((await describe(sound)).map(({ kind, packets }) => [kind, packets]), [['audio', 43]])
  assert.deepEqual(asked, [merging.audio.url])
})

test("otherwise the sound is copied out of the video's own file", async (t) => {
  serve(t, { 'https://v.redd.it/x/single.mp4': single })
  const sound = await loadSound(video())
  assert.deepEqual((await describe(sound)).map(({ kind, packets }) => [kind, packets]), [['audio', 15]])
})

test('saving the sound of a silent video says so', async (t) => {
  serve(t, { 'https://v.redd.it/x/single.mp4': pictureOnly })
  assert.equal(await saveSound(video()), 'silent')
})

test('download progress counts both files of a merge, and clears when done', async (t) => {
  serve(t, { [merging.hd.url]: pictureOnly, [merging.audio.url]: soundOnly })
  const item = video(merging)
  const seen = []
  const stop = subscribeProgress(() => seen.push(progressOf(item.id)))
  await loadFile(item)
  stop()
  const last = seen.filter(Boolean).at(-1)
  assert.deepEqual(last, { loaded: pictureOnly.size + soundOnly.size, total: pictureOnly.size + soundOnly.size })
  assert.equal(progressOf(item.id), undefined)
  forgetFiles([item])
})
