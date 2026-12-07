import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

process.env.VITE_RELAY_URL = 'https://relay.test'
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
after(() => vite.close())
const { extractBluesky } = await vite.ssrLoadModule('/src/lib/extractors/bluesky.ts')

const did = 'did:plc:z72i7hdynmk6r22z27h6tvur'
const pds = 'https://puffball.us-east.host.bsky.network'
const cidA = 'bafkreienhu3nspbm2f2v5q74arjtlvltdlgruzjvo6ndlggksp6l6zlf5a'
const cidB = 'bafkreifpa3vyizusbzwgmnpr4wgm4nhsztxolgvjr4gmzspmpwysltrnre'
const videoCid = 'bafkreiavlqznqay24hdpwzzr7tjsy65gbjggiwug2djr6nfw7lszaztrk4'
const blobUrl = (cid, owner = did, server = pds) =>
  `${server}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did: owner, cid })}`
const thumb = (cid, owner = did) => `https://cdn.bsky.app/img/feed_thumbnail/plain/${owner}/${cid}`
const fullsize = (cid, owner = did) => `https://cdn.bsky.app/img/feed_fullsize/plain/${owner}/${cid}`
const blob = (cid, mimeType) => ({ $type: 'blob', ref: { $link: cid }, mimeType, size: 1000 })
const plcDocument = { id: did, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: pds }] }

function imageView(cid, width = 570, height = 494) {
  return { thumb: thumb(cid), fullsize: fullsize(cid), alt: '', aspectRatio: { width, height } }
}

const videoView = {
  $type: 'app.bsky.embed.video#view',
  cid: videoCid,
  playlist: `https://video.bsky.app/watch/${encodeURIComponent(did)}/${videoCid}/playlist.m3u8`,
  thumbnail: `https://video.bsky.app/watch/${encodeURIComponent(did)}/${videoCid}/thumbnail.jpg`,
  aspectRatio: { width: 1080, height: 1728 },
}

function post({ embed, recordEmbed, labels = [], author = did }) {
  return {
    uri: `at://${author}/app.bsky.feed.post/3myx7vphq3s2j`,
    author: { did: author, handle: 'bsky.app', labels },
    record: { $type: 'app.bsky.feed.post', text: '', embed: recordEmbed },
    embed,
  }
}

/** Answers requests from a table of exact URLs; anything else is a test failure. */
function mockFetch(t, routes) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input) => {
    const href = String(input)
    calls.push(href)
    const route = Object.entries(routes).find(([prefix]) => href.startsWith(prefix))
    if (!route) throw new Error(`Unexpected request: ${href}`)
    const [status, body] = route[1]
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  })
  return calls
}

const THREAD = 'https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread'
const thread = (view) => ({ thread: { $type: 'app.bsky.feed.defs#threadViewPost', post: view } })

test('a photo post returns each original upload from the author\'s server, with the CDN thumbnail as preview', async (t) => {
  const calls = mockFetch(t, {
    [THREAD]: [200, thread(post({
      embed: { $type: 'app.bsky.embed.images#view', images: [imageView(cidA), imageView(cidB, 1000, 800)] },
      recordEmbed: { $type: 'app.bsky.embed.images', images: [{ image: blob(cidA, 'image/jpeg') }, { image: blob(cidB, 'image/png') }] },
    }))],
    [`https://plc.directory/${did}`]: [200, plcDocument],
  })

  const items = await extractBluesky(new URL('https://bsky.app/profile/bsky.app/post/3myx7vphq3s2j'))
  assert.deepEqual(items, [
    { type: 'image', url: blobUrl(cidA), preview: thumb(cidA), width: 570, height: 494, ext: 'jpg' },
    { type: 'image', url: blobUrl(cidB), preview: thumb(cidB), width: 1000, height: 800, ext: 'png' },
  ])
  const asked = new URL(calls[0])
  assert.equal(asked.searchParams.get('uri'), 'at://bsky.app/app.bsky.feed.post/3myx7vphq3s2j')
})

test('a gallery of up to ten photos keeps its order', async (t) => {
  const cids = [cidA, cidB, videoCid]
  mockFetch(t, {
    [THREAD]: [200, thread(post({
      embed: {
        $type: 'app.bsky.embed.gallery#view',
        items: cids.map((cid) => ({ $type: 'app.bsky.embed.gallery#viewImage', thumbnail: thumb(cid), fullsize: fullsize(cid), aspectRatio: { width: 1000, height: 1000 } })),
      },
      recordEmbed: { $type: 'app.bsky.embed.gallery', items: cids.map((cid) => ({ $type: 'app.bsky.embed.gallery#image', image: blob(cid, 'image/webp') })) },
    }))],
    [`https://plc.directory/${did}`]: [200, plcDocument],
  })

  const items = await extractBluesky(new URL('https://bsky.app/profile/bsky.app/post/3mnslrkd6ok2g'))
  assert.deepEqual(items.map((item) => [item.url, item.preview, item.ext]), cids.map((cid) => [blobUrl(cid), thumb(cid), 'webp']))
})

test('a video returns the uploaded MP4 rather than the HLS playlist', async (t) => {
  mockFetch(t, {
    [THREAD]: [200, thread(post({ embed: videoView, recordEmbed: { $type: 'app.bsky.embed.video', video: blob(videoCid, 'video/mp4') } }))],
    [`https://plc.directory/${did}`]: [200, plcDocument],
  })

  const items = await extractBluesky(new URL(`https://bsky.app/profile/${did}/post/3n2opitxdyc2j`))
  assert.deepEqual(items, [
    { type: 'video', url: blobUrl(videoCid), preview: videoView.thumbnail, width: 1080, height: 1728, ext: 'mp4' },
  ])
})

test('a quote post with photos returns its own photos, not the quoted post\'s', async (t) => {
  mockFetch(t, {
    [THREAD]: [200, thread(post({
      embed: {
        $type: 'app.bsky.embed.recordWithMedia#view',
        media: { $type: 'app.bsky.embed.images#view', images: [imageView(cidA)] },
        record: { record: { embeds: [{ $type: 'app.bsky.embed.images#view', images: [imageView(cidB)] }] } },
      },
      recordEmbed: {
        $type: 'app.bsky.embed.recordWithMedia',
        media: { $type: 'app.bsky.embed.images', images: [{ image: blob(cidA, 'image/jpeg') }] },
        record: { $type: 'app.bsky.embed.record', record: { uri: 'at://did:plc:other/app.bsky.feed.post/x', cid: 'bafy' } },
      },
    }))],
    [`https://plc.directory/${did}`]: [200, plcDocument],
  })

  const items = await extractBluesky(new URL('https://bsky.app/profile/bsky.app/post/3m6zx562tss2c'))
  assert.deepEqual(items.map((item) => item.url), [blobUrl(cidA)])
})

test('an account on did:web is resolved through its own did.json', async (t) => {
  const webDid = 'did:web:example.com'
  const server = 'https://pds.example.com'
  mockFetch(t, {
    [THREAD]: [200, thread(post({
      author: webDid,
      embed: { $type: 'app.bsky.embed.images#view', images: [{ thumb: thumb(cidA, webDid), fullsize: fullsize(cidA, webDid) }] },
      recordEmbed: { $type: 'app.bsky.embed.images', images: [{ image: blob(cidA, 'image/jpeg') }] },
    }))],
    'https://example.com/.well-known/did.json': [200, { id: webDid, service: [{ id: `${webDid}#atproto_pds`, serviceEndpoint: `${server}/` }] }],
  })

  const [item] = await extractBluesky(new URL('https://bsky.app/profile/example.com/post/3abc'))
  assert.equal(item.url, blobUrl(cidA, webDid, server))
})

test('when the author\'s server can\'t be found, photos fall back to the CDN as JPEG', async (t) => {
  mockFetch(t, {
    [THREAD]: [200, thread(post({
      embed: { $type: 'app.bsky.embed.images#view', images: [imageView(cidA)] },
      recordEmbed: { $type: 'app.bsky.embed.images', images: [{ image: blob(cidA, 'image/png') }] },
    }))],
    [`https://plc.directory/${did}`]: [404, { message: 'DID not registered' }],
  })

  const [item] = await extractBluesky(new URL('https://bsky.app/profile/bsky.app/post/3myx7vphq3s2j'))
  assert.equal(item.url, `${fullsize(cidA)}@jpeg`)
  assert.equal(item.ext, 'jpg')
})

test("when the account's own server can't be found, a video is asked of bsky.social, which redirects to it", async (t) => {
  mockFetch(t, {
    [THREAD]: [200, thread(post({ embed: videoView, recordEmbed: { $type: 'app.bsky.embed.video', video: blob(videoCid, 'video/mp4') } }))],
    [`https://plc.directory/${did}`]: [500, {}],
  })
  const [item] = await extractBluesky(new URL('https://bsky.app/profile/bsky.app/post/3n2opitxdyc2j'))
  assert.equal(item.url, `https://bsky.social/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid: videoCid })}`)
  assert.equal(item.ext, 'mp4')
})

test('a deleted post, or one whose handle no longer resolves, says it is not available', async (t) => {
  mockFetch(t, { [THREAD]: [400, { error: 'NotFound', message: 'Post not found' }] })
  await assert.rejects(extractBluesky(new URL('https://bsky.app/profile/bsky.app/post/3zzz')), /doesn't exist or isn't public/)
})

test('a thread answer for a missing or blocked post says it is not available', async (t) => {
  mockFetch(t, { [THREAD]: [200, { thread: { $type: 'app.bsky.feed.defs#notFoundPost', notFound: true } }] })
  await assert.rejects(extractBluesky(new URL('https://bsky.app/profile/bsky.app/post/3zzz')), /doesn't exist or isn't public/)
})

test('an account that hides its posts from signed-out visitors is respected', async (t) => {
  mockFetch(t, {
    [THREAD]: [200, thread(post({
      labels: [{ val: '!no-unauthenticated' }],
      embed: { $type: 'app.bsky.embed.images#view', images: [imageView(cidA)] },
      recordEmbed: { $type: 'app.bsky.embed.images', images: [{ image: blob(cidA, 'image/jpeg') }] },
    }))],
  })
  await assert.rejects(extractBluesky(new URL('https://bsky.app/profile/bsky.app/post/3myx7vphq3s2j')), /signed in/)
})

test('a profile link is not a post', async (t) => {
  mockFetch(t, {})
  await assert.rejects(extractBluesky(new URL('https://bsky.app/profile/bsky.app')), /\/post\//)
})
