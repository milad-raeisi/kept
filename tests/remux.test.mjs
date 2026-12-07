import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'
import { describe, makeMp4 } from './support/mp4.mjs'

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
after(() => vite.close())
const { mergeStreams, extractAudio, NoSoundError } = await vite.ssrLoadModule('/src/lib/remux.ts')

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-3, `${actual} ≈ ${expected}`)

test('a picture-only file and a sound-only file become one MP4 with every packet of both', async () => {
  const merged = await mergeStreams(await makeMp4({ frames: 30 }), await makeMp4({ audioFrames: 43 }), 'youtube-abc-1.mp4')
  assert.equal(merged.name, 'youtube-abc-1.mp4')
  assert.equal(merged.type, 'video/mp4')
  const [audio, video] = await describe(merged)
  assert.deepEqual({ ...audio, first: 0 }, { kind: 'audio', codec: 'aac', packets: 43, first: 0 })
  assert.deepEqual({ ...video, first: 0 }, { kind: 'video', codec: 'avc', packets: 30, first: 0 })
  close(audio.first, 0)
  close(video.first, 0)
})

test('sound that starts before zero shifts both tracks together, keeping them in sync', async () => {
  const merged = await mergeStreams(await makeMp4({ frames: 30 }), await makeMp4({ audioFrames: 43, audioStart: -0.05 }), 'x.mp4')
  const [audio, video] = await describe(merged)
  close(audio.first, 0)
  close(video.first, 0.05)
})

test('the sound of a video comes out as an M4A with only the audio track', async () => {
  const video = await makeMp4({ frames: 30, audioFrames: 43 })
  const sound = await extractAudio(video, 'x-1.m4a')
  assert.equal(sound.type, 'audio/mp4')
  assert.equal(sound.name, 'x-1.m4a')
  const tracks = await describe(sound)
  assert.deepEqual(tracks.map(({ kind, codec, packets }) => ({ kind, codec, packets })), [{ kind: 'audio', codec: 'aac', packets: 43 }])
})

test('a silent video says it has no sound', async () => {
  await assert.rejects(extractAudio(await makeMp4({ frames: 30 }), 'x.m4a'), NoSoundError)
})

test('merging fails plainly when the sound file has no sound', async () => {
  await assert.rejects(mergeStreams(await makeMp4({ frames: 30 }), await makeMp4({ frames: 30 }), 'x.mp4'), /no audio track/)
})
