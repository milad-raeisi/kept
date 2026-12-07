import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
  type EncodedPacket,
  type InputTrack,
  type MediaCodec,
} from 'mediabunny'

/**
 * Rewrapping video and sound files in the browser: the jobs yt-dlp hands to
 * ffmpeg. Packets are copied as they are and nothing is re-encoded, so it is
 * quick and loses no quality.
 *
 * Loaded on demand (import('./remux')), so the library stays out of the
 * main bundle.
 */

/**
 * Puts a picture-only file and a sound-only file into one MP4, like yt-dlp's
 * "bestvideo+bestaudio". Platforms only offer their sharpest videos this way
 * (YouTube above 360p, Facebook and Threads above 720p, Reddit's DASH files).
 */
export async function mergeStreams(video: Blob, audio: Blob, filename: string): Promise<File> {
  return withInputs([video, audio], async ([videoInput, audioInput]) => {
    const videoTrack = await videoInput.getPrimaryVideoTrack()
    const audioTrack = await audioInput.getPrimaryAudioTrack()
    if (!videoTrack) throw new Error('The picture file has no video track.')
    if (!audioTrack) throw new Error('The sound file has no audio track.')
    return writeMp4([videoTrack, audioTrack], filename, 'video/mp4')
  })
}

/**
 * The sound of a video, or of a sound-only stream, as an M4A file: yt-dlp's
 * --extract-audio, keeping the original codec.
 */
export async function extractAudio(media: Blob, filename: string): Promise<File> {
  return withInputs([media], async ([input]) => {
    const audioTrack = await input.getPrimaryAudioTrack()
    if (!audioTrack) throw new NoSoundError()
    return writeMp4([audioTrack], filename, 'audio/mp4')
  })
}

/** The video has no sound to save. */
export class NoSoundError extends Error {
  // download.ts checks the name, so that it needn't import this module.
  override name = 'NoSoundError'

  constructor() {
    super('This video has no sound.')
  }
}

async function withInputs<T>(blobs: Blob[], read: (inputs: Input[]) => Promise<T>): Promise<T> {
  const inputs = blobs.map((blob) => new Input({ source: new BlobSource(blob), formats: ALL_FORMATS }))
  try {
    return await read(inputs)
  } finally {
    for (const input of inputs) input.dispose()
  }
}

/** Copies the tracks' packets into a new MP4, in memory. */
async function writeMp4(tracks: InputTrack[], filename: string, type: string): Promise<File> {
  const format = new Mp4OutputFormat({ fastStart: 'in-memory' })
  const target = new BufferTarget()
  const output = new Output({ format, target })
  const supported = format.getSupportedCodecs()
  const copies = []
  for (const track of tracks) copies.push(await addTrack(output, track, supported))
  await output.start()

  try {
    // The tracks' clocks start together; shift them all by the same amount so
    // none starts before zero (MP4 can't), which keeps them in sync.
    const firsts = await Promise.all(tracks.map(async (track) => (await new EncodedPacketSink(track).getFirstPacket())?.timestamp ?? 0))
    const shift = -Math.min(0, ...firsts)
    // Fed side by side: each add() waits while the other tracks catch up, so
    // picture and sound end up interleaved.
    await Promise.all(copies.map((copy) => copy(shift)))
    await output.finalize()
  } catch (error) {
    await output.cancel().catch(() => {})
    throw error
  }

  if (!target.buffer) throw new Error('Rewrapping produced no file.')
  return new File([target.buffer], filename, { type })
}

/** Adds a track like `track` to the output; the returned function copies its packets over. */
async function addTrack(
  output: Output,
  track: InputTrack,
  supported: MediaCodec[],
): Promise<(shift: number) => Promise<void>> {
  if (track.isVideoTrack()) {
    const [codec, decoderConfig] = await Promise.all([track.getCodec(), track.getDecoderConfig()])
    if (!codec || !decoderConfig) throw new Error('The picture uses a codec this app does not know.')
    if (!supported.includes(codec)) throw new Error(`An MP4 file can't hold ${codec} video.`)
    const source = new EncodedVideoPacketSource(codec)
    output.addVideoTrack(source, { rotation: await track.getRotation() })
    return (shift) =>
      copyPackets(track, shift, (packet, first) => source.add(packet, first ? { decoderConfig } : undefined)).then(() =>
        source.close(),
      )
  }
  if (track.isAudioTrack()) {
    const [codec, decoderConfig] = await Promise.all([track.getCodec(), track.getDecoderConfig()])
    if (!codec || !decoderConfig) throw new Error('The sound uses a codec this app does not know.')
    if (!supported.includes(codec)) throw new Error(`An MP4 file can't hold ${codec} sound.`)
    const source = new EncodedAudioPacketSource(codec)
    output.addAudioTrack(source)
    return (shift) =>
      copyPackets(track, shift, (packet, first) => source.add(packet, first ? { decoderConfig } : undefined)).then(() =>
        source.close(),
      )
  }
  throw new Error('Only picture and sound tracks can be copied.')
}

async function copyPackets(
  track: InputTrack,
  shift: number,
  add: (packet: EncodedPacket, first: boolean) => Promise<void>,
): Promise<void> {
  let first = true
  for await (const packet of new EncodedPacketSink(track).packets()) {
    await add(shift ? packet.clone({ timestamp: packet.timestamp + shift }) : packet, first)
    first = false
  }
}
