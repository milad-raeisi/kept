"""Find every photo and video in one Instagram, X (Twitter) or LinkedIn post.

Usage: python extract.py <post-url>

Prints exactly one JSON object on stdout:
  {"ok": true, "title": "...", "items": [{"type": "video", "url": "...", ...}]}
  {"ok": false, "error": "..."}

Nothing is downloaded here. Each item carries the direct CDN URL (and any
headers that CDN expects); the Node server streams the file to the browser.

Optional environment variables, for posts that need a logged-in account:
  COOKIES_FROM_BROWSER  a browser to borrow cookies from, e.g. "chrome"
  COOKIES_FILE          path to a Netscape-format cookies.txt
"""

import html
import itertools
import json
import os
import re
import subprocess
import sys
from urllib.parse import urlparse

from yt_dlp import YoutubeDL
from yt_dlp.networking import Request
from yt_dlp.utils import determine_protocol

MAX_ITEMS = 50
GALLERY_DL_TIMEOUT = 60
VIDEO_EXTS = {'mp4', 'mov', 'm4v', 'webm', 'mkv'}
IMAGE_EXTS = {'jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'avif'}
BROWSER_UA = (
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
    '(KHTML, like Gecko) Chrome/140.0 Safari/537.36'
)


def platform_of(url):
    host = (urlparse(url).hostname or '').lower()

    def on(domain):
        return host == domain or host.endswith('.' + domain)

    if on('instagram.com'):
        return 'instagram'
    if on('x.com') or on('twitter.com'):
        return 'twitter'
    if on('linkedin.com'):
        return 'linkedin'
    return None


def ext_from_url(url, allowed, default):
    path = urlparse(url).path.lower()
    ext = path.rsplit('.', 1)[-1] if '.' in path.rsplit('/', 1)[-1] else ''
    return ext if ext in allowed else default


def clean_error(error):
    text = re.sub(r'\x1b\[[0-9;]*m', '', str(error)).strip()
    text = re.sub(r'^ERROR:\s*', '', text)
    text = re.sub(r'^\[[\w:]+\]\s*(?:[\w-]+:\s*)?', '', text)
    return text.split('\n', 1)[0] or 'Extraction failed.'


# The tools' own error text is written for developers; the app shows these.
FRIENDLY_ERRORS = [
    (r'empty media response|login|log in|cookies|401|403|private|restricted',
     'This post is private, removed, or needs a login. '
     'If it opens in a private browser window, wait a minute and try again.'),
    (r'unavailable|not found|404|does not exist|no longer|deleted',
     "This post doesn't exist or isn't public."),
    (r'no video|no media|no photo',
     'This post has no photos or videos.'),
    (r'429|rate.?limit|too many requests',
     'The platform is limiting requests right now. Wait a minute and try again.'),
    (r'timed? ?out',
     'The platform took too long to answer. Try again.'),
    (r'unsupported url',
     'That link is not a post. Open the post itself and copy its link.'),
    (r'HTTP Error 999',
     'LinkedIn refused the request. Make sure the link is to a public post.'),
]


def friendly_error(message):
    for pattern, friendly in FRIENDLY_ERRORS:
        if re.search(pattern, message, re.IGNORECASE):
            return friendly
    return message


# --- yt-dlp -----------------------------------------------------------------

class _SilentLogger:
    def debug(self, msg):
        pass

    def info(self, msg):
        pass

    def warning(self, msg):
        pass

    def error(self, msg):
        print(msg, file=sys.stderr)


def ytdlp_options():
    options = {
        'quiet': True,
        'no_warnings': True,
        'noprogress': True,
        'skip_download': True,
        # Photo-only Instagram posts have no video formats; keep them instead
        # of failing, their images arrive as thumbnails.
        'ignore_no_formats_error': True,
        'socket_timeout': 20,
        'logger': _SilentLogger(),
    }
    if browser := os.environ.get('COOKIES_FROM_BROWSER'):
        options['cookiesfrombrowser'] = (browser,)
    if cookie_file := os.environ.get('COOKIES_FILE'):
        options['cookiefile'] = cookie_file
    return options


def best_video_format(formats):
    """The best single file that holds the video (and its audio, if any).

    Only plain HTTP(S) files qualify: HLS/DASH streams would need ffmpeg to
    stitch together, and every platform here also offers a progressive MP4.
    """
    usable = []
    for index, fmt in enumerate(formats):
        if not fmt.get('url') or fmt.get('vcodec') == 'none' or fmt.get('fragments'):
            continue
        if (fmt.get('protocol') or determine_protocol(fmt)) not in ('http', 'https'):
            continue
        if fmt.get('ext') in ('mhtml', 'm3u8', 'mpd'):
            continue
        usable.append((index, fmt))

    # A video-only file is a last resort: it means the post has no audio.
    with_audio = [pair for pair in usable if pair[1].get('acodec') != 'none']
    pool = with_audio or usable
    if not pool:
        return None
    return max(pool, key=lambda pair: (
        pair[1].get('height') or 0,
        pair[1].get('width') or 0,
        pair[1].get('tbr') or 0,
    ))[1]


def best_thumbnail(node):
    thumbnails = [t for t in node.get('thumbnails') or [] if t.get('url')]
    if thumbnails:
        return max(
            enumerate(thumbnails),
            key=lambda pair: ((pair[1].get('width') or 0) * (pair[1].get('height') or 0), pair[0]),
        )[1]
    if node.get('thumbnail'):
        return {'url': node['thumbnail']}
    return None


def ytdlp_item(node, parent):
    headers = {**(parent.get('http_headers') or {}), **(node.get('http_headers') or {})}
    thumbnail = best_thumbnail(node) or best_thumbnail(parent)
    formats = node.get('formats') or ([node] if node.get('url') else [])

    video = best_video_format(formats)
    if video:
        return {
            'type': 'video',
            'url': video['url'],
            'ext': video.get('ext') if video.get('ext') in VIDEO_EXTS else 'mp4',
            'width': video.get('width'),
            'height': video.get('height'),
            'thumbnail': thumbnail and thumbnail['url'],
            'headers': {**headers, **(video.get('http_headers') or {})},
        }

    # No formats at all: a photo (Instagram serves the photo as the thumbnail).
    if not formats and thumbnail:
        return {
            'type': 'image',
            'url': thumbnail['url'],
            'ext': ext_from_url(thumbnail['url'], IMAGE_EXTS, 'jpg'),
            'width': thumbnail.get('width'),
            'height': thumbnail.get('height'),
            'thumbnail': thumbnail['url'],
            'headers': headers,
        }
    return None


def with_ytdlp(url):
    with YoutubeDL(ytdlp_options()) as ydl:
        info = ydl.extract_info(url, download=False, process=False)
        entries = info.get('entries')
        nodes = list(itertools.islice(entries, MAX_ITEMS)) if entries is not None else [info]

    items = []
    for node in nodes:
        if isinstance(node, dict) and node.get('_type') not in ('url', 'url_transparent'):
            if item := ytdlp_item(node, info):
                items.append(item)
    return info.get('title') or info.get('description'), items


# --- gallery-dl ---------------------------------------------------------------

def with_gallery_dl(url):
    command = [sys.executable, '-m', 'gallery_dl', '--dump-json']
    if browser := os.environ.get('COOKIES_FROM_BROWSER'):
        command += ['--cookies-from-browser', browser]
    if cookie_file := os.environ.get('COOKIES_FILE'):
        command += ['--cookies', cookie_file]
    command.append(url)

    result = subprocess.run(
        command, capture_output=True, text=True, timeout=GALLERY_DL_TIMEOUT, check=False)
    messages = json.loads(result.stdout or '[]')

    title, items, error = None, [], None
    for message in messages:
        kind = message[0]
        if kind == -1:
            error = error or message[1].get('message') or message[1].get('error')
        elif kind == 2:
            title = title or message[1].get('content') or message[1].get('description')
        elif kind == 3 and len(items) < MAX_ITEMS:
            media_url, meta = message[1], message[2]
            if not media_url.startswith(('https://', 'http://')):
                continue
            ext = (meta.get('extension') or '').lower()
            is_video = ext in VIDEO_EXTS or meta.get('type') in ('video', 'animated_gif')
            preview = None if is_video else small_twitter_image(media_url)
            items.append({
                'type': 'video' if is_video else 'image',
                'url': media_url,
                'ext': ext or ('mp4' if is_video else 'jpg'),
                'width': meta.get('width'),
                'height': meta.get('height'),
                'thumbnail': preview,
                'headers': {},
            })

    if not items and error:
        raise RuntimeError(error.strip("'\""))
    return title, items


def small_twitter_image(url):
    """X serves several sizes of each photo; previews don't need the original."""
    if 'pbs.twimg.com/media/' in url and 'name=' in url:
        return re.sub(r'name=\w+', 'name=small', url)
    return url


# --- LinkedIn photos --------------------------------------------------------

def with_linkedin_page(url):
    """LinkedIn photo posts: read the image links out of the public post page."""
    with YoutubeDL(ytdlp_options()) as ydl:
        page = ydl.urlopen(Request(url, headers={'User-Agent': BROWSER_UA})).read()
    page = page.decode('utf-8', 'replace')

    # Only look inside the post itself, not the "more posts" around it.
    start = page.find('main-feed-activity-card')
    end = page.find('</article>', max(start, 0))
    post = page[max(start, 0):end if end > 0 else None]

    largest = {}  # asset id -> (size, url); dicts keep first-seen order
    for match in re.finditer(r'https://media\.licdn\.com/dms/image/[^"\'\s<>]+', post):
        image_url = html.unescape(match.group(0))
        found = re.search(r'/image/(?:v2/)?([^/]+)/feedshare-shrink_(\d+)', image_url)
        if found:
            asset, size = found.group(1), int(found.group(2))
            if asset not in largest or size > largest[asset][0]:
                largest[asset] = (size, image_url)

    image_urls = [image_url for _, image_url in largest.values()]
    if not image_urls:
        og_image = re.search(r'<meta[^>]+property="og:image"[^>]+content="([^"]+)"', page)
        if og_image and 'feedshare' in og_image.group(1):
            image_urls = [html.unescape(og_image.group(1))]

    title = re.search(r'<meta[^>]+property="og:title"[^>]+content="([^"]*)"', page)
    items = [{
        'type': 'image',
        'url': image_url,
        'ext': 'jpg',
        'width': None,
        'height': None,
        'thumbnail': image_url,
        'headers': {},
    } for image_url in image_urls[:MAX_ITEMS]]
    return title and html.unescape(title.group(1)), items


# --- entry point --------------------------------------------------------------

STRATEGIES = {
    # yt-dlp reads public Instagram posts without a login; gallery-dl needs one.
    'instagram': [with_ytdlp, with_gallery_dl],
    # gallery-dl handles photo tweets; yt-dlp only handles video tweets.
    'twitter': [with_gallery_dl, with_ytdlp],
    'linkedin': [with_ytdlp, with_linkedin_page],
}


def extract(url):
    platform = platform_of(url)
    if not platform:
        return {'ok': False, 'error': 'Only Instagram, X (Twitter) and LinkedIn links are supported.'}

    errors = []
    for strategy in STRATEGIES[platform]:
        try:
            title, items = strategy(url)
        except Exception as error:  # noqa: BLE001 - every failure means "try the next tool"
            errors.append(clean_error(error))
            continue
        if items:
            return {'ok': True, 'platform': platform, 'title': title, 'items': items}

    for error in errors:
        print(f'{platform}: {error}', file=sys.stderr)  # the details, for the server log
    if not errors:
        return {'ok': False, 'error': 'No photos or videos were found at this link.'}
    return {'ok': False, 'error': friendly_error(errors[0])}


def main():
    if len(sys.argv) != 2:
        print(json.dumps({'ok': False, 'error': 'Usage: extract.py <url>'}))
        return 2
    print(json.dumps(extract(sys.argv[1]), ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
