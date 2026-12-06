# video-dl

Paste a link to an Instagram, X (Twitter) or LinkedIn post and download every photo and video in it.

Built with Vite, React, Tailwind, shadcn/ui and [animate-ui](https://animate-ui.com). A small Node server uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [gallery-dl](https://github.com/mikf/gallery-dl) to find the files.

## Run it

You need Node 22.18+ and Python 3.10+.

```sh
npm install
npm run setup   # Python tools, in .venv
npm run dev     # http://localhost:5173
```

`npm run dev` starts two processes: Vite on port 5173 and the API on port 8787. Vite forwards `/api` to the API.

To run the built app as one server on http://127.0.0.1:8787:

```sh
npm run build
npm start
```

## How it works

1. The browser sends the link to `POST /api/extract`.
2. The server runs [server/extract.py](server/extract.py), which asks yt-dlp and gallery-dl for the post's files. Nothing is downloaded at this step.
3. The browser gets back one `/api/media/:id` link per file. That link streams the file from the platform's servers, so previews play in the page and downloads get a clean filename. Nothing is saved on the server, and the links expire after an hour.

Which tool handles which platform:

| Platform  | First try  | Fallback                       |
| --------- | ---------- | ------------------------------ |
| Instagram | yt-dlp     | gallery-dl (needs a login)     |
| X         | gallery-dl | yt-dlp                         |
| LinkedIn  | yt-dlp     | photos read from the post page |

## Private posts and rate limits

Public posts work without a login. Instagram may stop answering logged-out requests after many in a row. To use a browser's login, start the app with that browser's cookies:

```sh
COOKIES_FROM_BROWSER=chrome npm run dev
# or a Netscape cookies.txt file:
COOKIES_FILE=/path/to/cookies.txt npm run dev
```

## When a platform changes

Platforms change their sites often, and yt-dlp and gallery-dl release fixes quickly. If links stop working, update the tools:

```sh
npm run setup
```

## Limits

- Videos are saved as the best single MP4 file the platform offers. Higher-quality streams that keep video and audio in separate files would need ffmpeg to join them, so they are skipped.
- LinkedIn photo posts are read from the public post page. If LinkedIn changes that page, photos may not be found; videos still work.
