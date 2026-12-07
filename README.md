# Kept

Paste a link to a post and save or share every photo and video in it. Links from Instagram, YouTube, X (Twitter), TikTok, Facebook, LinkedIn, Threads, Pinterest, Reddit and Bluesky work; the app works out which site a link is from. You can install it as an app, share posts to it from other apps (on an iPhone, through a Shortcut), and open `web+kept:` links with it.

**Live:** https://kept.sbc.om/

Built with Vite, React, Tailwind, shadcn/ui, [animate-ui](https://animate-ui.com) and [Three.js](https://threejs.org) (the animated logo).

## How it works

The app runs in your browser. It reads the post, finds the files, and loads them straight from the platform's servers wherever the platform allows it.

Most platforms don't let other websites read their pages or files (the browser blocks it, by the rule called CORS). For those, the app asks a small [Cloudflare Worker](worker/src/index.ts), the "relay", to fetch the public page or file and hand it back. The relay:

- fetches only from the platforms below, and only for this site;
- stores nothing;
- for YouTube and TikTok, asks for the file itself, because their file links only work for whoever asked for them: YouTube's for the same internet address, TikTok's with the cookie that the post's page set. YouTube's larger files come through in 10 MB pieces, as YouTube slows down a file asked for in one go.

Several platforms keep the picture and sound of their sharper videos in separate files (YouTube above 360p, Reddit, and often Facebook). Like [yt-dlp](https://github.com/yt-dlp/yt-dlp) with ffmpeg, the app downloads both and merges them into one MP4 in the browser, without re-encoding, using [Mediabunny](https://mediabunny.dev) (loaded only when needed). If merging fails, the best single file is saved instead. Every video also has a **Sound** button that saves its sound alone as an M4A file; a TikTok slideshow's music is listed as its own item.

| Platform  | Post read from                                              | Files saved from                     | Quality                                   |
| --------- | ----------------------------------------------------------- | ------------------------------------ | ----------------------------------------- |
| X         | api.fxtwitter.com, or X's embed API via the relay           | X's servers, directly                | original, quoted posts' media included    |
| Instagram | the public embed or post page, via the relay                | Instagram's servers, or the relay    | original                                  |
| YouTube   | YouTube's player API, from the browser                      | the relay                            | up to 1080p, merged; 360p in one file otherwise |
| TikTok    | the post page, via the relay                                | photos directly; videos via the relay | no watermark; the best H.264 file, or a sharper HEVC one where the device plays it |
| Facebook  | the post page, via the relay                                | Facebook's servers, directly         | photos original; videos in the best file with sound, or merged from DASH |
| LinkedIn  | the post page, via the relay                                | LinkedIn's servers, directly         | as LinkedIn serves it                     |
| Threads   | the post page or its embed, via the relay                   | Threads' servers, directly           | photos original, videos 720p              |
| Pinterest | Pinterest's widget API, or its resource API via the relay   | the relay                            | photos original, videos 720p              |
| Reddit    | Reddit's embed page, via the relay                          | Reddit's servers, or the relay       | original, videos up to 1080p, merged with sound |
| Bluesky   | Bluesky's public API, from the browser                      | the account's own server, directly   | original uploads                          |

Without the relay, X and Bluesky work fully, and YouTube finds and plays videos but opens them in a new tab to save. The rest need the relay.

YouTube's player API refuses requests from other websites but accepts ones with no origin, so the app sends that one request from a hidden, sandboxed frame.

## Deploying

Every push to `main` runs [.github/workflows/deploy.yml](.github/workflows/deploy.yml):

1. **Relay:** deploys the Worker to Cloudflare. It is skipped, with a notice, until the Cloudflare secrets below are set.
2. **Build:** runs the linter, then builds the app with the relay's address built in.
3. **Publish:** puts the build on GitHub Pages.

### One-time setup

GitHub Pages is already set to deploy from GitHub Actions (Settings → Pages → Source: GitHub Actions), with the custom domain `kept.sbc.om`. The build asks Pages where the site lives, so it also works without a custom domain, at `https://<owner>.github.io/<repo>/`. Turn on **Enforce HTTPS** there once GitHub has issued the domain's certificate: installing the app, sharing files and the share menu only work over HTTPS.

To turn on the relay, on Cloudflare's free plan (100,000 requests a day):

1. Make a free account at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up). Open **Workers & Pages** once, so Cloudflare gives your account a `workers.dev` address.
2. Go to **My Profile → API Tokens → Create Token**, choose the **Edit Cloudflare Workers** template, and create the token. Copy it.
3. Copy your **Account ID**. It is on the right of the **Workers & Pages** page.
4. In this repository on GitHub, open **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `CLOUDFLARE_API_TOKEN`: the token
   - `CLOUDFLARE_ACCOUNT_ID`: the account ID
5. Open **Actions → Deploy → Run workflow**, or push any commit.

The relay only answers requests from the origins in `ALLOWED_ORIGINS` in [worker/wrangler.toml](worker/wrangler.toml). In a fork, put your own site's origin there, such as `https://<user>.github.io` or your custom domain.

If you host the relay somewhere else, set its address as a repository **variable** named `RELAY_URL` instead of adding the secrets.

## Installing and sharing

Open the site, then:

- **Chrome or Edge on a computer:** click **Install** at the top of the page, or the install icon in the address bar.
- **Android:** in Chrome's menu, tap **Install app** (or **Add to Home screen**).
- **iPhone and iPad:** in Safari, tap Share → **Add to Home Screen**.

**Sharing a post to the app:** after installing on Android or ChromeOS, tap **Share** on a post in YouTube, Instagram, X or any other app and pick **Kept**. The app opens, finds the files and saves them.

**iPhone and iPad:** iOS doesn't let web apps receive shares, so a Shortcut stands in. Add [the Kept shortcut](https://www.icloud.com/shortcuts/4bde3db0690e4c188cfc43e5af164826), then tap **Share** on a post, scroll down and pick **Kept**. The shortcut URL-encodes whatever was shared and opens `https://kept.sbc.om/?link=<what was shared>` in Safari; the site picks the post's link out of it, then fetches and saves the post. Run on its own, it uses what you copied. To make your own (for a fork), build those same steps: URL Encode (Shortcut Input) → URL (`https://<your site>/?link=` followed by the URL Encoded Text) → Open URLs, with **Show in Share Sheet** turned on and URLs and Text as the accepted input.

You can also copy a link and paste it into the app; pasting into the empty box fetches the post right away.

**`web+kept:` links:** after installing on a computer, the app opens links like this one and downloads the post:

```
web+kept:https://x.com/user/status/1234567890
```

The first time, the browser asks whether Kept may open these links. Any page can link to the app this way, as can an `?link=` address:

```
https://kept.sbc.om/?link=https%3A%2F%2Fx.com%2Fuser%2Fstatus%2F1234567890
```

| Feature           | Where it works                                     |
| ----------------- | -------------------------------------------------- |
| Install           | Chrome, Edge, Samsung Internet; Safari on iOS/macOS |
| Share to the app  | Chrome and Edge on Android; ChromeOS; iPhone and iPad through the Shortcut |
| `web+kept:`       | Installed app in Chrome or Edge on a computer      |
| Works offline     | The app opens offline; posts need a connection     |

## Running it locally

You need Node 22.18 or later.

```sh
npm install
npm run dev   # app: http://localhost:5173, relay: http://localhost:8787
npm test      # the extractors' tests, offline
```

`npm run dev` runs Vite and the relay (`wrangler dev`) together. [.env.development](.env.development) points the app at the local relay.

The service worker, and so installing, only works in a production build:

```sh
VITE_RELAY_URL=http://localhost:8787 npm run build
npm run preview   # http://localhost:4173
npx wrangler dev --config worker/wrangler.toml --port 8787   # in a second terminal
```

## Where things are

| Path                                         | What it does                                       |
| -------------------------------------------- | -------------------------------------------------- |
| [src/lib/extractors/](src/lib/extractors/)   | Finds the files in a post, one file per platform   |
| [src/lib/platforms.ts](src/lib/platforms.ts) | The supported sites, and which one a link is from  |
| [src/lib/extract.ts](src/lib/extract.ts)     | Picks the extractor and names the files            |
| [src/lib/download.ts](src/lib/download.ts)   | Saves files to the device, and shares them         |
| [src/lib/remux.ts](src/lib/remux.ts)         | Merges separate picture and sound, and copies a video's sound out |
| [src/lib/incoming.ts](src/lib/incoming.ts)   | Reads shared links and `web+kept:` links           |
| [public/manifest.webmanifest](public/manifest.webmanifest), [public/sw.js](public/sw.js) | Install, share target, protocol handler, offline |
| [src/lib/logo-scene.ts](src/lib/logo-scene.ts) | The animated 3D logo (Three.js, loaded after the page) |
| [src/components/share-setup.tsx](src/components/share-setup.tsx) | The share-menu guide and the iPhone Shortcut link |
| [worker/](worker/)                           | The relay                                          |
| [tests/](tests/)                             | One test file per extractor; `npm test` runs them  |

## Limits

- Public posts only. Private accounts and posts behind a login can't be read.
- The platforms sometimes turn away requests from cloud servers like the relay's, or slow them down after many in a row. The app says so; try again later.
- Threads and Pinterest give at most 720p in a single file with sound, and YouTube 360p. YouTube's sharper qualities are merged from separate files, which the whole video has to fit in memory for; a very long video can be too much for a phone, and then the 360p file is saved.
- Cloudflare's free plan lets the relay make about 50 requests per file, so YouTube files over about 450 MB come through in larger pieces, which YouTube may serve more slowly.
- YouTube's and Reddit's file links expire after a few hours. Fetch the post again to get fresh ones.
- X posts are read through [fxtwitter](https://github.com/FixTweet/FxTwitter), a free third-party service.
- The platforms change their pages often. When one does, its extractor in `src/lib/extractors/` needs an update.
- Only download what you have the right to.
