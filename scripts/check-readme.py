"""Check README media and local links in both languages, including guides and roadmaps."""
import argparse
from functools import cache
from html.parser import HTMLParser
from http.client import HTTPException
from pathlib import Path
import re
import struct
import subprocess
from time import sleep
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from urllib.parse import unquote, urlsplit


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.targets = set()

    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            if value and name in ("href", "src"):
                self.targets.add(value)
            if name == "srcset" and value:
                self.targets.update(item.split()[0] for item in value.split(",") if item.strip())


@cache
def anchors(path):
    headings = re.findall(r"^#{1,6} +(.+)$", path.read_text(), re.M)
    return {"".join(c for c in h.lower() if c.isalnum() or c in " _-").replace(" ", "-")
            for h in headings}


def ask(request):
    """GitHub, too busy for a moment (429, 5xx) or cut off, is asked again before a link is called broken."""
    for pause in (2, 5, 10, 0):
        try:
            return urlopen(request, timeout=20)
        except OSError as exc:
            code = getattr(exc, "code", 503)
            if not pause or (code != 429 and code < 500):
                raise
        sleep(pause)


@cache
def fetch(url):
    request = Request(url, headers={"User-Agent": "Faro-README-check"})
    with ask(request) as response:
        return response.read()


@cache
def release_asset_error(url):
    request = Request(url, headers={"User-Agent": "Faro-README-check", "Range": "bytes=0-0"})
    try:
        with ask(request) as response:
            if response.status == 206:
                span = response.headers.get("Content-Range", "")
                if not re.fullmatch(r"bytes 0-0/(?:[1-9][0-9]*|\*)", span, re.I):
                    return "Invalid Content-Range for the first byte"
                if response.headers.get("Content-Length") not in (None, "1"):
                    return "Invalid length for a one-byte partial response"
            elif response.status != 200:
                return f"Unexpected HTTP status {response.status}"
            # A server can ignore Range and offer the whole package. Read just the first byte.
            if not response.read(1):
                return "Empty download"
    except HTTPError as exc:
        exc.close()
        return str(exc)
    except (OSError, HTTPException) as exc:
        return str(exc)
    return None


@cache
def public_commit(root):
    try:
        revision = subprocess.check_output(["git", "rev-parse", "--verify", "HEAD"], cwd=root, text=True).strip()
    except subprocess.CalledProcessError as exc:
        raise ValueError("Cannot identify the Git commit for public media") from exc
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("Invalid Git commit for public media")
    return revision


def public_target(url, root):
    parts = urlsplit(url)
    if parts.hostname == "raw.githubusercontent.com" and parts.path.startswith("/luumlabs/faro/"):
        media = re.fullmatch(r"/luumlabs/faro/[0-9a-f]{40}/(\.github/media/[\w.-]+)", parts.path)
        return bool(media and fetch(url) == (root / media[1]).read_bytes())
    if parts.hostname == "github.com" and parts.path.startswith("/luumlabs/faro/releases/tag/"):
        if not re.fullmatch(r"https://github\.com/luumlabs/faro/releases/tag/[\w.-]+", url):
            return False
        request = Request(url, method="HEAD", headers={"User-Agent": "Faro-README-check"})
        with ask(request) as response:
            return response.status == 200 and response.geturl() == url
    if parts.hostname == "github.com" and parts.path.startswith("/luumlabs/faro/releases/download/"):
        asset = re.fullmatch(r"/luumlabs/faro/releases/download/([\w.-]+)/([\w.-]+)", parts.path)
        if not asset or url != "https://github.com" + parts.path:
            return False
        error = release_asset_error(url)
        if error is not None:
            raise ValueError(error)
        return True
    return True


# A placeholder, Git LFS pointer or HTML error page also passes an existence check.
MEDIA_HEADERS = {
    ".gif": (0, (b"GIF87a", b"GIF89a")),
    ".jpg": (0, (b"\xff\xd8\xff",)),
    ".jpeg": (0, (b"\xff\xd8\xff",)),
    ".png": (0, (b"\x89PNG\r\n\x1a\n",)),
    ".mp4": (4, (b"ftyp",)),
    ".webp": (8, (b"WEBP",)),
}


def valid_media(path):
    signature = MEDIA_HEADERS.get(path.suffix.lower())
    if not signature:
        return True
    if not path.is_file():
        return False
    offset, headers = signature
    with path.open("rb") as stream:
        return stream.read(16).startswith(headers, offset)


@cache
def targets_in(readme):
    page = readme.read_text()
    links = Links()
    links.feed(page)
    # A linked thumbnail, [![alt](image)](film), has two separate destinations.
    links.targets.update(re.findall(r"\]\(([^)\s]+)\)", page))
    return links.targets


def unused_media(root, targets):
    """Only what the READMEs show lives in .github/media. Count both languages, including video links."""
    media = root / ".github/media"
    used = set()
    for target in targets:
        url = urlsplit(target)
        path = unquote(url.path)
        if url.hostname == "raw.githubusercontent.com":
            path = re.sub(r"^/luumlabs/faro/[0-9a-f]{40}/", "", path)
        elif url.netloc or url.scheme:
            continue
        used.add((root / path).resolve())
    return [f"{file.relative_to(root)}: unused README media"
            for file in sorted(media.rglob("*"))
            if file.is_file() and file.suffix.lower() in MEDIA_HEADERS and file.resolve() not in used]


def check(readme, public=False, *, root=None):
    root = root or readme.parent
    errors = []
    for target in sorted(targets_in(readme)):
        url = urlsplit(target)
        if url.scheme or url.netloc:
            if public:
                try:
                    if not public_target(target, root):
                        errors.append(f"{readme.name}: {target}")
                except (OSError, ValueError, HTTPException) as exc:
                    errors.append(f"{readme.name}: {target}: {exc}")
            continue
        path = readme.parent / unquote(url.path) if url.path else readme
        if not path.resolve().is_relative_to(root) or not path.exists() or (url.fragment and path.suffix == ".md" and
                                 unquote(url.fragment) not in anchors(path)):
            errors.append(f"{readme.name}: {target}")
        elif not valid_media(path):
            errors.append(f"{readme.name}: {target}: invalid media header")
        elif public and path.resolve().is_relative_to(root / ".github/media"):
            # Relative README links use the bytes at this commit, including videos linked with ?raw=1.
            try:
                asset = path.resolve().relative_to(root).as_posix()
                remote = f"https://raw.githubusercontent.com/luumlabs/faro/{public_commit(root)}/{asset}"
                if not public_target(remote, root):
                    errors.append(f"{readme.name}: {target}: public media differs from the checkout")
            except (OSError, ValueError, HTTPException) as exc:
                errors.append(f"{readme.name}: {target}: {exc}")
    return errors


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--public", action="store_true", help="also verify public Faro media and release assets on GitHub")
    options = parser.parse_args()
    social = root / ".github/social.png"
    with social.open("rb") as stream:
        header = stream.read(24)
    if header[:16] != bytes.fromhex("89504e470d0a1a0a0000000d49484452") or struct.unpack(">II", header[16:]) != (1280, 640):
        raise SystemExit("Invalid GitHub social preview")
    pages = [root / name for name in ("README.md", "README.es.md")]
    broken = [error for page in pages for error in check(page, options.public)]
    broken.extend(unused_media(root, set().union(*(targets_in(page) for page in pages))))
    guides = [*(root / "docs").glob("*.md"), *root.glob("ROADMAP*.md"), *root.glob("CHANGELOG.md")]
    for guide in sorted(guides):
        broken.extend(check(guide, options.public, root=root))
    if broken:
        raise SystemExit("\n".join(broken))
    print("Verified both READMEs, guides, roadmaps, changelog, media and social preview.")
