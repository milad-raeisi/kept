import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' })
after(() => vite.close())
const { extractInstagram } = await vite.ssrLoadModule('/src/lib/extractors/instagram.ts')
const link = new URL('https://www.instagram.com/reel/Df4ZOofhX_s/?utm_source=ig_web_copy_link')
const shortcode = 'Df4ZOofhX_s'
const video = 'https://scontent.cdninstagram.com/movie.mp4?signature=test&part=1'
const photo = 'https://scontent.cdninstagram.com/image.jpg'

function mockPages(t, media, blocked = false) {
  const context = { context: { shortcode, copyright_blocked: blocked }, gql_data: { shortcode_media: media } }
  const script = JSON.stringify({ contextJSON: JSON.stringify(context) })
  t.mock.method(globalThis, 'fetch', async (input) => {
    const target = new URL(new URL(input).searchParams.get('url'))
    const embed = target.pathname.endsWith('/embed/')
    return new Response(embed ? '<script>init(' + script + ')</script>' : 'Login', {
      headers: { 'X-Final-Url': embed ? target.href : 'https://www.instagram.com/accounts/login/' },
    })
  })
}

test('a public reel shared with tracking parameters returns its MP4 when the post page requires login', async (t) => {
  mockPages(t, { shortcode, is_video: true, display_url: photo, video_url: video, dimensions: { width: 720, height: 1280 } })
  const [item] = await extractInstagram(link)
  assert.deepEqual(item, { type: 'video', url: video, preview: photo, width: 720, height: 1280, ext: 'mp4' })
})

test('carousel downloads preserve order and keep video posters out of the file list', async (t) => {
  mockPages(t, { shortcode, edge_sidecar_to_children: { edges: [
    { node: { is_video: false, display_url: photo } },
    { node: { is_video: true, display_url: photo, video_url: video } },
  ] } })
  assert.deepEqual((await extractInstagram(link)).map(item => item.url), [photo, video])
})

test('a restricted embed does not supply downloadable files', async (t) => {
  mockPages(t, { shortcode, is_video: true, video_url: video }, true)
  await assert.rejects(extractInstagram(link))
})
