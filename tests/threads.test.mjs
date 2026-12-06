import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' })
after(() => vite.close())
const { extractThreads } = await vite.ssrLoadModule('/src/lib/extractors/threads.ts')

const code = 'DgYbSNCGED-'
const cdn = 'https://instagram.fxyz1-1.fna.fbcdn.net'
const version = (name, width, height, stp) => ({
  url: `${cdn}/v/t51.82787-15/${name}.webp${stp ? `?stp=${stp}` : ''}`,
  width,
  height,
})
// Like Threads: the original first, then smaller copies and square crops.
const candidates = (name) => [
  version(name, 2000, 1500),
  version(name, 1080, 810, 'dst-webp_s1080x1080'),
  version(name, 480, 360, 'dst-webp_s480x480'),
  version(name, 480, 480, 'c250.0.1500.1500a_dst-webp_s480x480'),
  version(name, 320, 240, 'dst-webp_s320x320'),
]
const mp4 = `${cdn}/o1/v/t16/f2/m84/clip.mp4?_nc_cat=1&oh=00_AQ`

const photoNode = (name) => ({ media_type: 1, original_width: 2000, original_height: 1500, image_versions2: { candidates: candidates(name) } })
const videoNode = (name) => ({
  media_type: 2,
  original_width: 1080,
  original_height: 1920,
  video_versions: [{ type: 101, url: mp4, width: 720, height: 1280 }],
  image_versions2: { candidates: [version(name, 640, 1136), version(name, 480, 852, 'dst-jpg_s480x480'), version(name, 480, 480, 'c0.420.1080.1080a_dst-jpg_s480x480')] },
})
const photoItem = (name) => ({
  type: 'image',
  url: version(name, 2000, 1500).url,
  preview: version(name, 480, 360, 'dst-webp_s480x480').url,
  width: 2000,
  height: 1500,
  ext: 'webp',
})
const videoItem = (name) => ({ type: 'video', url: mp4, preview: version(name, 480, 852, 'dst-jpg_s480x480').url, width: 720, height: 1280, ext: 'mp4' })

/** A post page the way Threads ships it: JSON in <script> tags, with related posts around it. */
const page = (media, related = []) =>
  `<script type="application/json" data-sjs>${JSON.stringify({
    require: [[0, 0, 0, { __bbox: { result: { data: { relatedPosts: { threads: [{ thread_items: related.map((post) => ({ post })) }] }, media } } } }]],
  })}</script>`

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

test('threads.net, threads.com and /t/ links all read the post from threads.com', async (t) => {
  const requested = mockRelay(t, () => ({ text: page({ code, ...photoNode('a') }) }))
  const forms = {
    [`https://www.threads.net/@zuck/post/${code}`]: `https://www.threads.com/@zuck/post/${code}`,
    [`https://threads.com/@mark.z_1/post/${code}/media?xmt=AQG0`]: `https://www.threads.com/@mark.z_1/post/${code}`,
    [`https://www.threads.net/t/${code}/`]: `https://www.threads.com/t/${code}`,
    [`https://www.threads.com/t/${code}`]: `https://www.threads.com/t/${code}`,
  }
  for (const [link, target] of Object.entries(forms)) {
    assert.deepEqual(await extractThreads(new URL(link)), [photoItem('a')], link)
    assert.equal(requested.at(-1), target, link)
  }
})

test('a single photo comes at its original size with an uncropped preview', async (t) => {
  mockRelay(t, () => ({ text: page({ code, ...photoNode('a') }) }))
  const [item] = await extractThreads(new URL(`https://www.threads.com/@zuck/post/${code}`))
  assert.deepEqual(item, photoItem('a'))
})

test('a video returns its MP4 with a poster', async (t) => {
  mockRelay(t, () => ({ text: page({ code, ...videoNode('v') }) }))
  assert.deepEqual(await extractThreads(new URL(`https://www.threads.com/@meta/post/${code}`)), [videoItem('v')])
})

test('a carousel keeps its order of photos and videos, and related posts are left out', async (t) => {
  const carousel = { code, media_type: 8, carousel_media: [photoNode('a'), videoNode('v'), photoNode('b')], image_versions2: { candidates: candidates('cover') } }
  const related = [{ code: 'Other1', ...photoNode('z') }, { code: 'Other2', ...videoNode('y') }]
  mockRelay(t, () => ({ text: page(carousel, related) }))
  assert.deepEqual(await extractThreads(new URL(`https://www.threads.com/@meta/post/${code}`)), [
    photoItem('a'),
    videoItem('v'),
    photoItem('b'),
  ])
})

test('a text-only post has nothing to download', async (t) => {
  const requested = mockRelay(t, () => ({ text: page({ code, media_type: 19, image_versions2: { candidates: [] }, video_versions: null }) }))
  assert.deepEqual(await extractThreads(new URL(`https://www.threads.com/@zuck/post/${code}`)), [])
  assert.equal(requested.length, 1)
})

test('a post that does not exist is reported as missing', async (t) => {
  mockRelay(t, () => ({ finalUrl: 'https://www.threads.com/?error=invalid_post', text: '<html></html>' }))
  await assert.rejects(extractThreads(new URL('https://www.threads.com/@zuck/post/AAAAAAAAAAA')), /doesn't exist/)
})

test('behind a login wall, the embed page supplies the files', async (t) => {
  const jpgFromWebp = 'https://scontent.cdninstagram.com/v/t51.82787-15/900_n.webp?stp=dst-jpg_e35_tt6&amp;_nc_cat=111'
  const embed = [
    '<div class="Embed"><img class="img" src="https://scontent.cdninstagram.com/v/t51.82787-19/avatar.jpg?stp=dst-jpg_s150x150" />',
    '<div class="MediaScrollContainerFull MediaScrollContainer"><div class="MediaContainer">',
    `<div class="MediaScrollImageContainer"><img class="img" src="${jpgFromWebp}" /></div>`,
    `<div class="MediaScrollImageContainer"><video controls="1"><source src="${mp4.replaceAll('&', '&amp;')}" /></video></div>`,
    '</div></div><div class="PostDateContainer"><span class="Timestamp">Nov 30, 2026</span></div></div>',
  ].join('')
  const requested = mockRelay(t, (target) =>
    target.pathname.endsWith('/embed/')
      ? { text: embed }
      : { finalUrl: 'https://www.threads.com/login?next=x', text: '<html>Log in</html>' },
  )
  const jpg = jpgFromWebp.replace('&amp;', '&')
  assert.deepEqual(await extractThreads(new URL(`https://www.threads.com/@zuck/post/${code}`)), [
    { type: 'image', url: jpg, preview: jpg, width: null, height: null, ext: 'jpg' },
    { type: 'video', url: mp4, preview: null, width: null, height: null, ext: 'mp4' },
  ])
  assert.equal(requested[1], `https://www.threads.com/t/${code}/embed/`)
})

test('when neither the page nor the embed shows the post, it is reported as private or removed', async (t) => {
  mockRelay(t, (target) => ({
    text: target.pathname.endsWith('/embed/') ? '<div class="EmbedError"><span class="ErrorText">Thread not available</span></div>' : '<html>Log in</html>',
  }))
  await assert.rejects(extractThreads(new URL(`https://www.threads.com/@zuck/post/${code}`)), /private, removed/)
})

test('rate limiting becomes a plain message', async (t) => {
  mockRelay(t, () => ({ status: 429 }))
  await assert.rejects(extractThreads(new URL(`https://www.threads.com/@zuck/post/${code}`)), /limiting requests/)
})

test('links that are not a post are refused before any request', async (t) => {
  const requested = mockRelay(t, () => ({}))
  for (const link of ['https://www.threads.com/@zuck', 'https://www.threads.net/']) {
    await assert.rejects(extractThreads(new URL(link)), /copy its link/, link)
  }
  assert.deepEqual(requested, [])
})
