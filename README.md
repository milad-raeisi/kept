# video-dl

Paste a link to an Instagram, X (Twitter) or LinkedIn post and download every photo and video in it. You can install it as an app, share posts to it from other apps, and open `web+videodl:` links with it.

**Live:** https://milad-raeisi.github.io/video-dl/

Built with Vite, React, Tailwind, shadcn/ui and [animate-ui](https://animate-ui.com).

## How it works

The app runs in your browser. It reads the post, finds the files, and downloads them straight from the platform's servers. Nothing passes through a server of ours except the post page for Instagram and LinkedIn.

Instagram and LinkedIn don't let other websites read their pages (the browser blocks it, by the rule called CORS). For those two, the app asks a small [Cloudflare Worker](worker/src/index.ts), the "relay", to fetch the public post page and hand it back. The relay:

- fetches only Instagram, LinkedIn and X addresses, and only for this site;
- stores nothing;
- streams the few Instagram videos the browser can't load directly.

| Platform  | Post read from                                   | Files downloaded from               |
| --------- | ------------------------------------------------ | ----------------------------------- |
| X         | api.fxtwitter.com, or X's embed API via the relay | X's servers, directly               |
| Instagram | Instagram's public embed or post page via the relay | Instagram's servers, or the relay   |
| LinkedIn  | the relay                                        | LinkedIn's servers, directly        |

X works without the relay. Instagram and LinkedIn need it.

## Deploying

Every push to `main` runs [.github/workflows/deploy.yml](.github/workflows/deploy.yml):

1. **Relay:** deploys the Worker to Cloudflare. It is skipped, with a notice, until the Cloudflare secrets below are set.
2. **Build:** runs the linter, then builds the app with the relay's address built in.
3. **Publish:** puts the build on GitHub Pages.

### One-time setup

GitHub Pages is already set to deploy from GitHub Actions (Settings → Pages → Source: GitHub Actions).

To turn on the relay, on Cloudflare's free plan (100,000 requests a day):

1. Make a free account at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up). Open **Workers & Pages** once, so Cloudflare gives your account a `workers.dev` address.
2. Go to **My Profile → API Tokens → Create Token**, choose the **Edit Cloudflare Workers** template, and create the token. Copy it.
3. Copy your **Account ID**. It is on the right of the **Workers & Pages** page.
4. In this repository on GitHub, open **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `CLOUDFLARE_API_TOKEN`: the token
   - `CLOUDFLARE_ACCOUNT_ID`: the account ID
5. Open **Actions → Deploy → Run workflow**, or push any commit.

The relay only answers requests from the origins in `ALLOWED_ORIGINS` in [worker/wrangler.toml](worker/wrangler.toml). In a fork, put your own `https://<user>.github.io` there.

If you host the relay somewhere else, set its address as a repository **variable** named `RELAY_URL` instead of adding the secrets.

## Installing and sharing

Open the site, then:

- **Chrome or Edge on a computer:** click **Install** at the top of the page, or the install icon in the address bar.
- **Android:** in Chrome's menu, tap **Install app** (or **Add to Home screen**).
- **iPhone and iPad:** in Safari, tap Share → **Add to Home Screen**.

**Sharing a post to the app:** after installing on Android or ChromeOS, tap **Share** on a post in Instagram, X or LinkedIn and pick **video-dl**. The app opens, finds the files and saves them. iOS doesn't let web apps receive shares. There, copy the link and paste it into the app; pasting into the empty box fetches the post right away.

**`web+videodl:` links:** after installing on a computer, the app opens links like this one and downloads the post:

```
web+videodl:https://x.com/user/status/1234567890
```

The first time, the browser asks whether video-dl may open these links. Any page can link to the app this way, as can an `?link=` address:

```
https://milad-raeisi.github.io/video-dl/?link=https%3A%2F%2Fx.com%2Fuser%2Fstatus%2F1234567890
```

| Feature           | Where it works                                     |
| ----------------- | -------------------------------------------------- |
| Install           | Chrome, Edge, Samsung Internet; Safari on iOS/macOS |
| Share to the app  | Chrome and Edge on Android; ChromeOS               |
| `web+videodl:`    | Installed app in Chrome or Edge on a computer      |
| Works offline     | The app opens offline; posts need a connection     |

## Running it locally

You need Node 22.18 or later.

```sh
npm install
npm run dev   # app: http://localhost:5173, relay: http://localhost:8787
```

`npm run dev` runs Vite and the relay (`wrangler dev`) together. [.env.development](.env.development) points the app at the local relay.

The service worker, and so installing, only works in a production build:

```sh
VITE_RELAY_URL=http://localhost:8787 BASE_PATH=/video-dl/ npm run build
BASE_PATH=/video-dl/ npm run preview   # http://localhost:4173/video-dl/
npx wrangler dev --config worker/wrangler.toml --port 8787   # in a second terminal
```

## Where things are

| Path                                         | What it does                                       |
| -------------------------------------------- | -------------------------------------------------- |
| [src/lib/extractors/](src/lib/extractors/)   | Finds the files in a post, one file per platform   |
| [src/lib/extract.ts](src/lib/extract.ts)     | Picks the extractor and names the files            |
| [src/lib/download.ts](src/lib/download.ts)   | Saves files to the device                          |
| [src/lib/incoming.ts](src/lib/incoming.ts)   | Reads shared links and `web+videodl:` links        |
| [public/manifest.webmanifest](public/manifest.webmanifest), [public/sw.js](public/sw.js) | Install, share target, protocol handler, offline |
| [worker/](worker/)                           | The relay                                          |

## Limits

- Public posts only. Private accounts and posts behind a login can't be read.
- Instagram and LinkedIn sometimes turn away requests from cloud servers, or slow them down after many in a row. The app says so; try again later.
- X posts are read through [fxtwitter](https://github.com/FixTweet/FxTwitter), a free third-party service.
- The platforms change their pages often. When one does, its extractor in `src/lib/extractors/` needs an update.
- Only download what you have the right to.
