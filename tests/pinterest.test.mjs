import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

process.env.VITE_RELAY_URL = 'https://relay.test'
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
after(() => vite.close())
const { extractPinterest } = await vite.ssrLoadModule('/src/lib/extractors/pinterest.ts')

const id = '424605071146494361'
const path = 'e8/8f/40/e88f40880d378afd9ef05e4fbb10fd92'
const sized = (size, ext = 'jpg') => `https://i.pinimg.com/${size}/${path}.${ext}`
const widget = (pinId) => `https://widgets.pinterest.com/v3/pidgets/pins/info/?pin_ids=${pinId}`
const pinPage = (pinId) => `https://www.pinterest.com/pin/${pinId}/`
const photoPin = { id, is_video: false, videos: null, story_pin_data: null, images: { '236x': { url: sized('236x'), width: 236, height: 310 }, '564x': { url: sized('564x'), width: 564, height: 742 } } }

const videoList = (signature, extra = {}) => ({
  V_HLSV4: { url: `https://v1.pinimg.com/videos/iht/hls/${signature}.m3u8`, width: 1080, height: 1920, thumbnail: `https://i.pinimg.com/videos/thumbnails/originals/${signature}.0000000.jpg` },
  V_720P: { url: `https://v1.pinimg.com/videos/iht/expMp4/${signature}_720w.mp4`, width: 1080, height: 1920, thumbnail: `https://i.pinimg.com/videos/thumbnails/originals/${signature}.0000000.jpg` },
  ...extra,
})

/** The pin page, reduced to what matters: the original's address in its data and its JSON-LD. */
const pageHtml = (ext = 'png') => `<html><head>
  <script data-test-id="leaf-snippet" type="application/ld+json">{"@type":"SocialMediaPosting","image":"${sized('originals', ext)}"}</script>
  <script>window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__("q", {"data":{"v3GetPinQueryv2":{"data":{
    "images_564x":{"url":"${sized('564x')}","height":742,"width":564},
    "images_orig":{"url":"${sized('originals', ext)}","height":1464,"width":1112,"__typename":"ImageDetails"}}}}});</script>
  </head></html>`

/**
 * Widget requests answer from `api`; relay pages from `pages` (keyed by the
 * URL the relay is asked for). Returns every URL the extractor asked for.
 */
function mockFetch(t, api, pages = {}, resources = {}) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(String(input))
    // The relay's /pinterest route: Pinterest's resource API, by pin id.
    if (url.origin === 'https://relay.test' && url.pathname === '/pinterest') {
      const pinId = url.searchParams.get('id')
      calls.push(`resource:${pinId}`)
      const data = resources[pinId]
      return data ? Response.json({ resource_response: { status: 'success', data } }) : new Response('{}', { status: 404 })
    }
    if (url.origin === 'https://relay.test') {
      const target = url.searchParams.get('url')
      calls.push(target)
      const page = pages[target]
      if (!page) throw new Error(`Unexpected relay request: ${target}`)
      return new Response(page.html ?? '', { status: page.status ?? 200, headers: { 'X-Final-Url': page.finalUrl ?? target } })
    }
    calls.push(url.href)
    if (!(url.href in api)) throw new Error(`Unexpected request: ${url.href}`)
    return Response.json(api[url.href])
  })
  return calls
}

const answer = (pin) => ({ status: 'success', code: 0, data: [pin] })

test('a photo pin returns the original upload, even when it is a PNG and the copies are JPEGs', async (t) => {
  mockFetch(t, { [widget(id)]: answer(photoPin) }, { [pinPage(id)]: { html: pageHtml('png') } })

  const items = await extractPinterest(new URL(`https://www.pinterest.com/pin/${id}/`))
  assert.deepEqual(items, [{ type: 'image', url: sized('originals', 'png'), preview: sized('564x'), width: 1112, height: 1464, ext: 'png' }])
})

test('without the pin page, a photo falls back to the 1200px copy', async (t) => {
  mockFetch(t, { [widget(id)]: answer(photoPin) }, { [pinPage(id)]: { status: 503, html: 'busy' } })

  const [item] = await extractPinterest(new URL(`https://www.pinterest.com/pin/${id}/`))
  assert.equal(item.url, sized('1200x'))
  assert.equal(item.ext, 'jpg')
})

test('the slugged form and regional domains all find the pin id', async (t) => {
  const links = [
    `https://www.pinterest.co.uk/pin/plaid-checks--${id}/`,
    `https://de.pinterest.com/pin/${id}/?utm_source=share`,
    `https://www.pinterest.de/pin/${id}`,
    `https://pinterest.ca/pin/${id}/sent/?invite_code=abc`,
  ]
  const calls = mockFetch(t, { [widget(id)]: answer(photoPin) }, { [pinPage(id)]: { html: pageHtml('png') } })
  for (const link of links) assert.equal((await extractPinterest(new URL(link)))[0].url, sized('originals', 'png'))
  assert.equal(calls.filter((call) => call === widget(id)).length, links.length)
})

test('pin.it short links are followed through the relay, and the page they land on is reused', async (t) => {
  const calls = mockFetch(t, { [widget(id)]: answer(photoPin) }, {
    'https://pin.it/4oFzE0ewl': { finalUrl: `https://www.pinterest.com/pin/${id}/sent/?invite_code=x&sfo=1`, html: pageHtml('jpg') },
  })

  const [item] = await extractPinterest(new URL('https://pin.it/4oFzE0ewl'))
  assert.equal(item.url, sized('originals', 'jpg'))
  // The resource API was asked for the original first (it has none here), then the landed page was reused.
  assert.deepEqual(calls, ['https://pin.it/4oFzE0ewl', widget(id), `resource:${id}`])
})

test('a pin.it link that lands anywhere but a pin says so', async (t) => {
  mockFetch(t, {}, { 'https://pin.it/zzzz': { finalUrl: 'https://www.pinterest.com/' } })
  await assert.rejects(extractPinterest(new URL('https://pin.it/zzzz')), /doesn't lead to a pin/)
})

test('a video pin returns the MP4, not the HLS stream, at the size of the file', async (t) => {
  const signature = '92/e3/9f/92e39faaeea05b7b18e7d88084f1a38a'
  mockFetch(t, { [widget('368450813289009318')]: answer({ ...photoPin, id: '368450813289009318', videos: { video_list: videoList(signature) } }) })

  const items = await extractPinterest(new URL('https://www.pinterest.com/pin/368450813289009318/'))
  assert.deepEqual(items, [{
    type: 'video',
    url: `https://v1.pinimg.com/videos/iht/expMp4/${signature}_720w.mp4`,
    preview: `https://i.pinimg.com/videos/thumbnails/originals/${signature}.0000000.jpg`,
    width: 720,
    height: 1280,
    ext: 'mp4',
  }])
})

test('a video offered only as HLS is reported', async (t) => {
  const { V_HLSV4 } = videoList('a/b/c/abc')
  mockFetch(t, { [widget('1')]: answer({ ...photoPin, id: '1', videos: { video_list: { V_HLSV4 } } }) })
  await assert.rejects(extractPinterest(new URL('https://www.pinterest.com/pin/1/')), /only offers this video as a stream \(HLS\)/)
})

test('a story (idea) pin returns every page in order: videos as MP4, photos as originals', async (t) => {
  const original = (name) => ({ url: `https://i.pinimg.com/originals/aa/bb/cc/${name}.jpg`, width: 1080, height: 1920 })
  const imageBlock = (name) => ({
    type: 'story_pin_image_block',
    block_type: 2,
    image: { images: { originals: original(name), '736x': { url: `https://i.pinimg.com/736x/aa/bb/cc/${name}.jpg`, width: 736, height: 1308 } } },
  })
  const pages = [
    { blocks: [{ type: 'story_pin_video_block', block_type: 3, video: { video_list: videoList('a6/7d/c1/first') } }] },
    { blocks: [{ type: 'story_pin_paragraph_block', text: 'Step two' }, imageBlock('second')] },
    { blocks: [imageBlock('third'), imageBlock('fourth')] },
    { blocks: [{ type: 'story_pin_paragraph_block', text: 'Text over a picture' }], image: { images: { originals: original('fifth') } } },
  ]
  mockFetch(t, { [widget('768145280242627892')]: answer({ ...photoPin, id: '768145280242627892', story_pin_data: { page_count: 4, pages } }) })

  const items = await extractPinterest(new URL('https://www.pinterest.com/pin/768145280242627892/'))
  assert.deepEqual(items.map((item) => [item.type, item.url.split('/').pop()]), [
    ['video', 'first_720w.mp4'],
    ['image', 'second.jpg'],
    ['image', 'third.jpg'],
    ['image', 'fourth.jpg'],
    ['image', 'fifth.jpg'],
  ])
  assert.deepEqual([items[1].width, items[1].height, items[1].preview], [1080, 1920, 'https://i.pinimg.com/736x/aa/bb/cc/second.jpg'])
})

test('a deleted pin, or one on a secret board, says it is not available', async (t) => {
  mockFetch(t, { [widget('1')]: { status: 'success', code: 0, data: [{ id: '1', error: 'Not found' }] } })
  await assert.rejects(extractPinterest(new URL('https://www.pinterest.com/pin/1/')), /doesn't exist or isn't public/)
})

test('a board or profile link is not a pin', async (t) => {
  mockFetch(t, {})
  await assert.rejects(extractPinterest(new URL('https://www.pinterest.com/pinterest/ideas/')), /\/pin\//)
})

const orig = { url: sized('originals', 'png'), width: 1080, height: 1920 }

test("a photo's original comes from the resource API with its size, without reading the pin page", async (t) => {
  const calls = mockFetch(t, { [widget(id)]: answer(photoPin) }, {}, { [id]: { ...photoPin, images: { ...photoPin.images, orig } } })
  const [item] = await extractPinterest(new URL(`https://www.pinterest.com/pin/${id}/`))
  assert.deepEqual(item, { type: 'image', url: orig.url, preview: sized('564x'), width: 1080, height: 1920, ext: 'png' })
  assert.deepEqual(calls, [widget(id), `resource:${id}`])
})

test('a pin the widgets API does not know is read from the resource API', async (t) => {
  const video = { ...photoPin, images: { orig }, videos: { video_list: videoList('abc') } }
  mockFetch(t, { [widget(id)]: { status: 'success', code: 0, data: [] } }, {}, { [id]: video })
  const [item] = await extractPinterest(new URL(`https://www.pinterest.com/pin/${id}/`))
  assert.equal(item.type, 'video')
  assert.match(item.url, /\.mp4/)
})

test('a pin neither API knows says it is not available', async (t) => {
  mockFetch(t, { [widget(id)]: { status: 'success', code: 0, data: [] } })
  await assert.rejects(extractPinterest(new URL(`https://www.pinterest.com/pin/${id}/`)), /doesn't exist or isn't public/)
})
