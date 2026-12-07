import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

process.env.VITE_RELAY_URL = 'https://relay.test'
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
after(() => vite.close())
const { extractTwitter } = await vite.ssrLoadModule('/src/lib/extractors/twitter.ts')

const id = '1578353380363501568'
const link = new URL(`https://x.com/someone/status/${id}?s=20`)
const fxUrl = `https://api.fxtwitter.com/status/${id}`
const photo = 'https://pbs.twimg.com/media/BhxWutnCEAAtEQ6.jpg?name=orig'
const ownVideo = 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/720x720/own.mp4?tag=12'
const quotedVideo = 'https://video.twimg.com/amplify_video/2/vid/avc1/1280x720/quoted.mp4'
const cardIcon = 'https://pbs.twimg.com/card_img/3/icon?format=jpg&name=orig'

/** FxTwitter at its own address; the relay's /page for X's embed API. */
function mockFetch(t, { fx, syndication }) {
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(String(input))
    if (url.href === fxUrl) return typeof fx === 'number' ? new Response('', { status: fx }) : Response.json(fx)
    if (url.origin === 'https://relay.test' && url.pathname === '/page') {
      const target = new URL(url.searchParams.get('url'))
      assert.equal(target.hostname, 'cdn.syndication.twimg.com')
      return new Response(JSON.stringify(syndication), { headers: { 'X-Final-Url': target.href } })
    }
    throw new Error(`Unexpected request: ${url.href}`)
  })
}

test("a post's photos and videos come in order, then the quoted post's, without an ad's icon", async (t) => {
  mockFetch(t, {
    fx: {
      code: 200,
      tweet: {
        media: { all: [
          { type: 'photo', url: photo, width: 1920, height: 1080 },
          { type: 'video', url: ownVideo, thumbnail_url: 'https://pbs.twimg.com/thumb.jpg', width: 1080, height: 1080 },
        ] },
        quote: { media: { all: [
          { type: 'video', url: quotedVideo, width: 1280, height: 720 },
          { type: 'photo', url: cardIcon, width: 246, height: 246 },
        ] } },
      },
    },
  })

  const items = await extractTwitter(link)
  assert.deepEqual(items.map((item) => [item.type, item.url]), [['image', photo], ['video', ownVideo], ['video', quotedVideo]])
  assert.equal(items[0].preview, 'https://pbs.twimg.com/media/BhxWutnCEAAtEQ6.jpg?name=small')
  // The file's own size (720×720), not the upload's (1080×1080).
  assert.deepEqual([items[1].width, items[1].height], [720, 720])
})

test('a post whose only video is in the post it quotes still returns that video', async (t) => {
  mockFetch(t, { fx: { code: 200, tweet: { quote: { media: { all: [{ type: 'video', url: quotedVideo }] } } } } })
  assert.deepEqual((await extractTwitter(link)).map((item) => item.url), [quotedVideo])
})

test("when FxTwitter fails, X's embed API gives the post's, the quoted post's and an ad card's media", async (t) => {
  const unified = {
    media_entities: {
      3: { type: 'photo', media_url_https: cardIcon },
      4: { type: 'video', media_url_https: 'https://pbs.twimg.com/card_thumb.jpg', video_info: { variants: [
        { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/card.m3u8' },
        { content_type: 'video/mp4', bitrate: 832000, url: 'https://video.twimg.com/amplify_video/4/vid/avc1/640x360/card.mp4' },
      ] } },
    },
  }
  mockFetch(t, {
    fx: 500,
    syndication: {
      __typename: 'Tweet',
      mediaDetails: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/own.jpg', original_info: { width: 800, height: 600 } }],
      quoted_tweet: { mediaDetails: [{ type: 'video', media_url_https: 'https://pbs.twimg.com/q.jpg', video_info: { variants: [
        { content_type: 'video/mp4', bitrate: 256000, url: 'https://video.twimg.com/vid/avc1/480x270/low.mp4' },
        { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/vid/avc1/1280x720/high.mp4' },
      ] } }] },
      card: { name: 'unified_card', binding_values: { unified_card: { string_value: JSON.stringify(unified) } } },
    },
  })

  const items = await extractTwitter(link)
  assert.deepEqual(items.map((item) => [item.url, item.width, item.height]), [
    ['https://pbs.twimg.com/media/own.jpg?name=orig', 800, 600],
    ['https://video.twimg.com/vid/avc1/1280x720/high.mp4', 1280, 720],
    ['https://video.twimg.com/amplify_video/4/vid/avc1/640x360/card.mp4', 640, 360],
  ])
})

test('an empty answer from the embed API is a failure, not a post without media', async (t) => {
  mockFetch(t, { fx: 500, syndication: {} })
  await assert.rejects(extractTwitter(link), /empty answer/)
})

test('a deleted post says it is not available', async (t) => {
  mockFetch(t, { fx: { code: 404 } })
  await assert.rejects(extractTwitter(link), /doesn't exist or isn't public/)
  mockFetch(t, { fx: 500, syndication: { __typename: 'TweetTombstone' } })
  await assert.rejects(extractTwitter(link), /doesn't exist or isn't public/)
})
