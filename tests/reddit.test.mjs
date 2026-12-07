import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

process.env.VITE_RELAY_URL = 'https://relay.test'
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' })
after(() => vite.close())
const { extractReddit } = await vite.ssrLoadModule('/src/lib/extractors/reddit.ts')

/** HTML attribute escaping, as Reddit's server renders it. */
const escape = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
const tracking = (post) => `data-faceplate-tracking-context="${escape(JSON.stringify({ post, subreddit: { name: 'reddit' } }))}"`

/** An embed page in the shape embed.reddit.com serves: tracking data, then the post's media. */
function embedPage(post, media = '') {
  return `<!doctype html><html><body><shreddit-app>
    <faceplate-tracker source="global" action="click" noun="embed" ${tracking({ id: post.id })}></faceplate-tracker>
    <faceplate-tracker source="global" action="click" noun="embed" ${tracking({ translation_state: false, created_timestamp: 1, ...post })}>
      ${media}
    </faceplate-tracker>
  </shreddit-app></body></html>`
}

const previewOf = (name, width) =>
  `https://preview.redd.it/recap-is-back-v0-${name}?width=${width}&crop=smart&auto=webp&s=83d020461108eb7e674ff5b3c666c8e1f4bc2210`

function galleryPage(id, sources) {
  const pages = sources.map(({ src, srcset }, index) => `
    <li slot="page-${index + 1}" class="h-100 w-100 relative">
      <faceplate-img src="${escape(src)}" alt="" role="presentation"></faceplate-img>
      <shreddit-aspect-ratio style="--aspect-ratio: 1.77;">
        <a href="https://www.reddit.com/r/reddit/comments/${id}/x/?utm_source=embedv2&amp;utm_medium=post_embed">
          <img alt="r/reddit - photo" loading="lazy" src="${escape(src)}"${srcset ? ` srcset="${escape(srcset)}"` : ''} sizes="100vw">
        </a>
      </shreddit-aspect-ratio>
      <gallery-caption image-caption="Caption > with a bracket" image-index="${index + 1}"></gallery-caption>
    </li>`).join('')
  return `<gallery-carousel post-id="t3_${id}" advance-animation><ul>${pages}</ul></gallery-carousel>`
}

const mp4 = (height, width, codec = 'H264') => ({
  source: {
    bitrateBps: height * 1000,
    dimensions: { height, width },
    url: `https://packaged-media.redd.it/hynwcs24l1se1/pb/m2-res_${height}p.mp4?m=DASHPlaylist.mpd&v=1&e=1796572800&s=sig${height}`,
    videoCodec: codec,
  },
})
const poster = 'https://external-preview.redd.it/04-01-2025-v0-abc.png?width=640&crop=smart&format=pjpg&auto=webp&s=1d18'

function playerTag(permutations) {
  const packaged = JSON.stringify({ playbackMp4s: { duration: 10, permutations } })
  return `<shreddit-player src="https://v.redd.it/hynwcs24l1se1/HLSPlaylist.m3u8?f=hd&amp;v=1" autoplay
    packaged-media-json="${escape(packaged)}" post-id="t3_1jo5n8w" poster="${escape(poster)}"
    preview="https://v.redd.it/hynwcs24l1se1/DASH_96.mp4"><source src="x" type="application/vnd.apple.mpegURL"></shreddit-player>`
}

/**
 * Relay pages come from `pages` (keyed by the URL the relay is asked for);
 * other requests go to `direct`. Returns every URL the extractor asked for.
 */
function mockFetch(t, pages, direct = {}) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(String(input))
    if (url.origin === 'https://relay.test' && url.pathname === '/page') {
      const target = url.searchParams.get('url')
      calls.push(target)
      const page = pages[target]
      if (!page) throw new Error(`Unexpected relay request: ${target}`)
      const { status = 200, html = '', finalUrl = target } = typeof page === 'string' ? { html: page } : page
      return new Response(html, { status, headers: { 'X-Final-Url': finalUrl } })
    }
    calls.push(url.href)
    if (!(url.href in direct)) throw new Error(`Unexpected request: ${url.href}`)
    return new Response(direct[url.href])
  })
  return calls
}

const embedUrl = (id, subreddit = 'reddit') => `https://embed.reddit.com/r/${subreddit}/comments/${id}/`

test('a gallery returns every photo at full size from i.redd.it, with unescaped addresses', async (t) => {
  const id = '1apbpkh'
  const page = embedPage({ id: `t3_${id}`, url: `https://www.reddit.com/gallery/${id}`, nsfw: false, type: 'gallery' }, galleryPage(id, [
    { src: previewOf('4mimeikv38ic1.jpg', 640), srcset: `${previewOf('4mimeikv38ic1.jpg', 1080)} 1080w` },
    { src: previewOf('e5x7eikv38ic1.png', 640) },
    { src: 'https://preview.redd.it/q9z1x8.webp?width=640&auto=webp&s=1' },
  ]))
  mockFetch(t, { [embedUrl(id, 'redditmobile')]: page })

  const items = await extractReddit(new URL(`https://www.reddit.com/r/redditmobile/comments/${id}/ios_settings/`))
  assert.deepEqual(items.map((item) => [item.url, item.ext]), [
    ['https://i.redd.it/4mimeikv38ic1.jpg', 'jpg'],
    ['https://i.redd.it/e5x7eikv38ic1.png', 'png'],
    ['https://i.redd.it/q9z1x8.webp', 'webp'],
  ])
  assert.equal(items[0].preview, previewOf('4mimeikv38ic1.jpg', 640))
  assert.ok(items.every((item) => !item.url.includes('&amp;') && !item.preview.includes('&amp;')))
})

test('a gallery of GIFs keeps the GIFs and previews them with a smaller copy', async (t) => {
  const id = '1gzqfkx'
  const gif = 'https://i.redd.it/u6yd1ktae33e1.gif'
  const smaller = previewOf('u6yd1ktae33e1.gif', 600)
  mockFetch(t, {
    [embedUrl(id)]: embedPage({ id: `t3_${id}`, url: `https://www.reddit.com/gallery/${id}`, type: 'gallery' }, galleryPage(id, [
      { src: gif, srcset: `${previewOf('u6yd1ktae33e1.gif', 320)} 320w, ${smaller} 600w` },
    ])),
  })

  const [item] = await extractReddit(new URL(`https://old.reddit.com/r/reddit/comments/${id}/recap_is_back/`))
  assert.deepEqual(item, { type: 'image', url: gif, preview: smaller, width: null, height: null, ext: 'gif' })
})

test('a v.redd.it video returns the largest H.264 MP4 that has sound, not the silent DASH file', async (t) => {
  const id = '1jo5n8w'
  mockFetch(t, {
    [embedUrl(id, 'GamesOnReddit')]: embedPage(
      { id: `t3_${id}`, url: 'https://v.redd.it/hynwcs24l1se1', nsfw: false, type: 'video' },
      playerTag([mp4(220, 392), mp4(1080, 1920), mp4(2160, 3840, 'HEVC'), mp4(720, 1280)]),
    ),
  })

  const items = await extractReddit(new URL(`https://new.reddit.com/r/GamesOnReddit/comments/${id}/04012025/`))
  assert.deepEqual(items, [{
    type: 'video',
    url: 'https://packaged-media.redd.it/hynwcs24l1se1/pb/m2-res_1080p.mp4?m=DASHPlaylist.mpd&v=1&e=1796572800&s=sig1080',
    preview: poster,
    width: 1920,
    height: 1080,
    ext: 'mp4',
  }])
})

const dashManifest = (sound = true) => `<MPD><Period><AdaptationSet contentType="video">
    <Representation bandwidth="1" height="480" id="1" mimeType="video/mp4" width="854">
      <BaseURL>DASH_480.mp4</BaseURL></Representation>
    <Representation bandwidth="2" height="720" id="2" mimeType="video/mp4" width="1280">
      <BaseURL>DASH_720.mp4</BaseURL></Representation></AdaptationSet>
    ${sound ? `<AdaptationSet contentType="audio">
    <Representation bandwidth="64000" id="3" mimeType="audio/mp4"><BaseURL>DASH_AUDIO_64.mp4</BaseURL></Representation>
    <Representation bandwidth="128000" id="4" mimeType="audio/mp4"><BaseURL>DASH_AUDIO_128.mp4</BaseURL></Representation>
    </AdaptationSet>` : ''}</Period></MPD>`

test('without packaged MP4s, the DASH picture plays and is merged with the richest DASH sound when saved', async (t) => {
  const id = '1abcdef'
  const calls = mockFetch(
    t,
    { [embedUrl(id)]: embedPage({ id: `t3_${id}`, url: 'https://v.redd.it/oldvideo1', type: 'video' }) },
    { 'https://v.redd.it/oldvideo1/DASHPlaylist.mpd': dashManifest() },
  )

  const [item] = await extractReddit(new URL(`https://www.reddit.com/r/reddit/comments/${id}/`))
  assert.equal(item.url, 'https://v.redd.it/oldvideo1/DASH_720.mp4')
  assert.deepEqual([item.width, item.height], [1280, 720])
  assert.deepEqual(item.audio, { url: 'https://v.redd.it/oldvideo1/DASH_AUDIO_128.mp4' })
  // The 1080p file was looked for (and isn't there here), so 720p is the sharpest.
  assert.ok(calls.includes('https://v.redd.it/oldvideo1/DASH_1080.mp4'))
  assert.deepEqual(item.hd, { url: 'https://v.redd.it/oldvideo1/DASH_720.mp4', width: 1280, height: 720 })
})

test('the 1080p file Reddit leaves out of the manifest is merged when it exists', async (t) => {
  const id = '1abcdeg'
  mockFetch(
    t,
    { [embedUrl(id)]: embedPage({ id: `t3_${id}`, url: 'https://v.redd.it/hdvideo1', type: 'video' }) },
    { 'https://v.redd.it/hdvideo1/DASHPlaylist.mpd': dashManifest(), 'https://v.redd.it/hdvideo1/DASH_1080.mp4': '' },
  )

  const [item] = await extractReddit(new URL(`https://www.reddit.com/r/reddit/comments/${id}/`))
  assert.deepEqual(item.hd, { url: 'https://v.redd.it/hdvideo1/DASH_1080.mp4', width: 1920, height: 1080 })
  assert.equal(item.url, 'https://v.redd.it/hdvideo1/DASH_720.mp4')
})

test('a DASH video without sound is saved as it is, with nothing to merge', async (t) => {
  const id = '1abcdeh'
  const calls = mockFetch(
    t,
    { [embedUrl(id)]: embedPage({ id: `t3_${id}`, url: 'https://v.redd.it/mute1', type: 'video' }) },
    { 'https://v.redd.it/mute1/DASHPlaylist.mpd': dashManifest(false) },
  )

  const [item] = await extractReddit(new URL(`https://www.reddit.com/r/reddit/comments/${id}/`))
  assert.equal(item.url, 'https://v.redd.it/mute1/DASH_720.mp4')
  assert.equal(item.hd, undefined)
  assert.equal(item.audio, undefined)
  assert.ok(!calls.includes('https://v.redd.it/mute1/DASH_1080.mp4'))
})

test('videos inside a text post are found through their players, each with its sound', async (t) => {
  const id = 'wzqkxp'
  const player = (asset) => `<shreddit-player src="https://v.redd.it/link/${id}/asset/${asset}/HLSPlaylist.m3u8?f=sd&amp;v=1" poster="https://preview.redd.it/${asset}.png"></shreddit-player>`
  mockFetch(
    t,
    { [embedUrl(id)]: embedPage({ id: `t3_${id}`, url: `https://www.reddit.com/r/reddit/comments/${id}/x/`, type: 'poll' }, player('a1b2c3') + player('d4e5f6')) },
    {
      [`https://v.redd.it/link/${id}/asset/a1b2c3/DASHPlaylist.mpd`]: dashManifest(),
      [`https://v.redd.it/link/${id}/asset/d4e5f6/DASHPlaylist.mpd`]: dashManifest(),
    },
  )

  const items = await extractReddit(new URL(`https://www.reddit.com/r/reddit/comments/${id}/x/`))
  assert.deepEqual(items.map((item) => [item.url, item.audio?.url, item.preview]), [
    [`https://v.redd.it/link/${id}/asset/a1b2c3/DASH_720.mp4`, `https://v.redd.it/link/${id}/asset/a1b2c3/DASH_AUDIO_128.mp4`, 'https://preview.redd.it/a1b2c3.png'],
    [`https://v.redd.it/link/${id}/asset/d4e5f6/DASH_720.mp4`, `https://v.redd.it/link/${id}/asset/d4e5f6/DASH_AUDIO_128.mp4`, 'https://preview.redd.it/d4e5f6.png'],
  ])
})

test('a single-photo post returns the upload, previewed by the resized copy the embed shows', async (t) => {
  const id = '1y63y08'
  const shown = 'https://preview.redd.it/sunset-on-mars-v0-7985jy3y6z3i1.jpeg?width=640&crop=smart&auto=webp&s=3550'
  mockFetch(t, {
    [embedUrl(id)]: embedPage(
      { id: `t3_${id}`, url: 'https://i.redd.it/7985jy3y6z3i1.jpeg', nsfw: false, type: 'image' },
      `<shreddit-aspect-ratio><img alt="" src="${escape(shown)}"></shreddit-aspect-ratio>`,
    ),
  })

  // redd.it links carry no subreddit; the embed page accepts any real one.
  const [item] = await extractReddit(new URL(`https://redd.it/${id}`))
  assert.deepEqual(item, { type: 'image', url: 'https://i.redd.it/7985jy3y6z3i1.jpeg', preview: shown, width: null, height: null, ext: 'jpeg' })
})

test('share links are followed through the relay to the post', async (t) => {
  const id = '1y63y08'
  const share = 'https://www.reddit.com/r/nasa/s/Ab12Cd34Ef'
  const calls = mockFetch(t, {
    [share]: { finalUrl: `https://www.reddit.com/r/nasa/comments/${id}/sunset_on_mars/?share_id=x&utm_medium=web3x` },
    [embedUrl(id, 'nasa')]: embedPage({ id: `t3_${id}`, url: 'https://i.redd.it/7985jy3y6z3i1.jpeg', type: 'image' }),
  })

  const [item] = await extractReddit(new URL(share))
  assert.equal(item.url, 'https://i.redd.it/7985jy3y6z3i1.jpeg')
  assert.deepEqual(calls, [share, embedUrl(id, 'nasa')])
})

test('a share link that no longer leads to a post says so', async (t) => {
  mockFetch(t, { 'https://www.reddit.com/r/reddit/s/expired1': { finalUrl: 'https://www.reddit.com/r/reddit/' } })
  await assert.rejects(extractReddit(new URL('https://www.reddit.com/r/reddit/s/expired1')), /doesn't lead to a post/)
})

test('a crosspost of a video is followed to the original post', async (t) => {
  const calls = mockFetch(t, {
    [embedUrl('1jo76yq')]: embedPage({ id: 't3_1jo76yq', url: 'https://v.redd.it/hynwcs24l1se1', type: 'crosspost' }),
    'https://www.reddit.com/video/hynwcs24l1se1': { finalUrl: 'https://www.reddit.com/r/GamesOnReddit/comments/1jo5n8w/04012025/' },
    [embedUrl('1jo5n8w', 'GamesOnReddit')]: embedPage({ id: 't3_1jo5n8w', url: 'https://v.redd.it/hynwcs24l1se1', type: 'video' }, playerTag([mp4(720, 1280)])),
  })

  const [item] = await extractReddit(new URL('https://np.reddit.com/r/reddit/comments/1jo76yq/04012025/'))
  assert.match(item.url, /m2-res_720p\.mp4/)
  assert.equal(calls.length, 3)
})

test('a v.redd.it link is traced back to its post', async (t) => {
  mockFetch(t, {
    'https://www.reddit.com/video/hynwcs24l1se1': { finalUrl: 'https://www.reddit.com/r/GamesOnReddit/comments/1jo5n8w/04012025/' },
    [embedUrl('1jo5n8w', 'GamesOnReddit')]: embedPage({ id: 't3_1jo5n8w', url: 'https://v.redd.it/hynwcs24l1se1', type: 'video' }, playerTag([mp4(480, 854)])),
  })
  const [item] = await extractReddit(new URL('https://v.redd.it/hynwcs24l1se1'))
  assert.equal(item.height, 480)
})

test('photo addresses and Reddit\'s photo viewer need no request at all', async (t) => {
  const calls = mockFetch(t, {})
  const direct = await extractReddit(new URL('https://i.redd.it/7985jy3y6z3i1.jpeg'))
  const viewer = await extractReddit(new URL('https://www.reddit.com/media?url=https%3A%2F%2Fpreview.redd.it%2Fsunset-v0-7985jy3y6z3i1.jpeg%3Fwidth%3D640'))
  assert.equal(direct[0].url, 'https://i.redd.it/7985jy3y6z3i1.jpeg')
  assert.equal(viewer[0].url, 'https://i.redd.it/7985jy3y6z3i1.jpeg')
  assert.equal(calls.length, 0)
})

test('a missing, removed or private post says it is not available', async (t) => {
  mockFetch(t, { [embedUrl('1zzzzzz')]: embedPage({ id: 't3_1zzzzzz', url: 'https://www.reddit.com/r/reddit/comments/1zzzzzz/x' }) })
  await assert.rejects(extractReddit(new URL('https://www.reddit.com/r/reddit/comments/1zzzzzz/x/')), /doesn't exist or isn't public/)
})

test('an NSFW post whose media Reddit withholds says why', async (t) => {
  mockFetch(t, { [embedUrl('1nsfw00')]: embedPage({ id: 't3_1nsfw00', url: 'https://www.reddit.com/gallery/1nsfw00', nsfw: true, type: 'gallery' }) })
  await assert.rejects(extractReddit(new URL('https://www.reddit.com/r/reddit/comments/1nsfw00/x/')), /NSFW/)
})

test('a post that links to another site points there', async (t) => {
  mockFetch(t, { [embedUrl('1y8asky', 'nasa')]: embedPage({ id: 't3_1y8asky', url: 'https://youtu.be/u8BshUqFFBA', type: 'link' }) })
  await assert.rejects(extractReddit(new URL('https://www.reddit.com/r/nasa/comments/1y8asky/walk/')), /links to youtu\.be/)
})

test('a text post has nothing to download', async (t) => {
  mockFetch(t, { [embedUrl('1habm06')]: embedPage({ id: 't3_1habm06', url: 'https://www.reddit.com/r/reddit/comments/1habm06/x/', type: 'text' }) })
  assert.deepEqual(await extractReddit(new URL('https://www.reddit.com/r/reddit/comments/1habm06/x/')), [])
})

test('rate limiting is reported plainly', async (t) => {
  mockFetch(t, { [embedUrl('1jo5n8w')]: { status: 429 } })
  await assert.rejects(extractReddit(new URL('https://www.reddit.com/comments/1jo5n8w')), /limiting requests/)
})

test('a subreddit link is not a post', async (t) => {
  mockFetch(t, {})
  await assert.rejects(extractReddit(new URL('https://www.reddit.com/r/reddit/')), /\/comments\//)
})
