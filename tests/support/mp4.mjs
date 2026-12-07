import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
} from 'mediabunny'

// A 320×240 H.264 stream's parameter sets (avcC), and AAC-LC 44.1 kHz stereo's config.
const SPS = [0x67, 0x42, 0xc0, 0x1e, 0xd9, 0x01, 0x41, 0xfb, 0x01, 0x10, 0x00, 0x00, 0x03, 0x00, 0x10, 0x00, 0x00, 0x03, 0x03, 0xc0, 0xf1, 0x62, 0xe4, 0x80]
const PPS = [0x68, 0xcb, 0x83, 0xcb, 0x20]
const AVCC = new Uint8Array([1, 0x42, 0xc0, 0x1e, 0xff, 0xe1, 0, SPS.length, ...SPS, 1, 0, PPS.length, ...PPS])
const VIDEO_CONFIG = { codec: 'avc1.42c01e', codedWidth: 320, codedHeight: 240, description: AVCC }
const AUDIO_CONFIG = { codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 2, description: new Uint8Array([0x12, 0x10]) }
const FRAME = 1 / 30
const AAC_FRAME = 1024 / 44100

/** An MP4 holding only the tracks asked for, with made-up packets at the given start times. */
export async function makeMp4({ frames = 0, videoStart = 0, audioFrames = 0, audioStart = 0 }) {
  const target = new BufferTarget()
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target })
  const video = frames ? new EncodedVideoPacketSource('avc') : null
  const audio = audioFrames ? new EncodedAudioPacketSource('aac') : null
  if (video) output.addVideoTrack(video)
  if (audio) output.addAudioTrack(audio)
  await output.start()
  for (let i = 0; i < frames; i++) {
    const data = new Uint8Array([0, 0, 0, 2, i === 0 ? 0x65 : 0x41, i])
    await video.add(new EncodedPacket(data, i === 0 ? 'key' : 'delta', videoStart + i * FRAME, FRAME), i === 0 ? { decoderConfig: VIDEO_CONFIG } : undefined)
  }
  for (let i = 0; i < audioFrames; i++) {
    const data = new Uint8Array([0x21, i % 256, 0x40])
    await audio.add(new EncodedPacket(data, 'key', audioStart + i * AAC_FRAME, AAC_FRAME), i === 0 ? { decoderConfig: AUDIO_CONFIG } : undefined)
  }
  video?.close()
  audio?.close()
  await output.finalize()
  return new Blob([target.buffer], { type: 'video/mp4' })
}

/** What a file holds: per track, its kind, packet count and first timestamp. */
export async function describe(blob) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })
  const tracks = []
  for (const track of await input.getTracks()) {
    const timestamps = []
    for await (const packet of new EncodedPacketSink(track).packets()) timestamps.push(packet.timestamp)
    tracks.push({ kind: track.isVideoTrack() ? 'video' : 'audio', codec: await track.getCodec(), packets: timestamps.length, first: timestamps[0] })
  }
  input.dispose()
  return tracks.sort((a, b) => a.kind.localeCompare(b.kind))
}
