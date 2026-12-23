"""Check what Git will ship, including staged changes. Never print file contents."""
import argparse
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import unicodedata

PRIVATE = re.compile(rb"-----BEGIN (?:OPENSSH |EC |RSA |DSA |ENCRYPTED )?PRIVATE KEY-----\s[A-Za-z0-9+/=\s]{32,}-----END")
TOKEN = re.compile(
    rb"(?<![A-Za-z0-9_])(?:github_pat_[A-Za-z0-9_]{80,}|gh[pousr]_[a-zA-Z0-9]{36,}"
    rb"|sk-[A-Za-z0-9_-]{48,}|sk-[a-zA-Z0-9]{32,}|gsk_[a-zA-Z0-9]{40,}"
    rb"|AIza[a-zA-Z0-9_-]{35}|tskey-(?:auth|api|client|oauth)-[a-zA-Z0-9_-]{32,}"
    rb"|[sr]k_live_[a-zA-Z0-9]{20,}|glpat-[a-zA-Z0-9_-]{20,}|hf_[a-zA-Z0-9]{34,}|xox[abprs]-[a-zA-Z0-9-]{20,})(?![A-Za-z0-9_])"
)
LOCAL = {".env", ".npmrc", ".netrc", "signing.local.xcconfig", "id_ed25519", "id_rsa", "credentials.json", "secrets.dev.json"}
FORBIDDEN = {".p8", ".p12", ".pfx", ".mobileprovision", ".provisionprofile", ".certsigningrequest", ".cer", ".keychain", ".keychain-db", ".sqlite", ".sqlite3", ".db"}

SIDECAR = re.compile(r"\.(?:sqlite3?|db)-(?:wal|shm|journal)$")
# The repository contains synthetic examples of macOS home directories and tailnets.
HOME_DIR = re.compile(rb"/Users/([A-Za-z0-9._-]+)")
NETWORK = re.compile(rb"([A-Za-z0-9-]+)\.ts\.net\b", re.I)
SAMPLE_USERS = frozenset(b"a ana ella lupe marta me nadie otra p x".split())
SAMPLE_NETWORKS = frozenset(b"example faro-qa fixture tail-scale tail0000 tail1234 x".split())
# Three literal fixtures also occur in old revisions. Allow these exact values only inside tests.
SAMPLE_KEYS = {
    b"gsk_" + b"FAKEfakeFAKEfake0123456789abcdefABCDEFz37Q",
    b"gsk_" + b"FAKEotraOTRAotra0123456789abcdefABCDEF9xY1",
    b"sk-" + b"FAKEfakeFAKEfake0123456789abcdefPq3z",
}
PLACEHOLDER = re.compile(rb"@@[A-Z_]+@@")


def inspect(path, content, *, historical=False):
    name = path.name.lower()
    relative = unicodedata.normalize("NFC", path.as_posix()).lower()
    if (name in LOCAL or path.suffix.lower() in FORBIDDEN or SIDECAR.search(name)
            or relative.startswith("publicar/") or relative == "deploy/diseño.md"):
        return "local state or signing material"
    if name.startswith(".env.") and not name.endswith((".example", ".sample", ".template")):
        return "environment file"
    fixture = relative.startswith(("server/test/", "ui/test/")) and name.endswith(".test.ts")
    if PRIVATE.search(content) or any(not fixture or key[0] not in SAMPLE_KEYS for key in TOKEN.finditer(content)):
        return "possible embedded credential"
    if b"/Users/" in content and any(user not in SAMPLE_USERS for user in HOME_DIR.findall(content)):
        return "possible personal home directory"
    if b".ts.net" in content.lower():
        # One historical QR test used this literal before switching to the shared QA network.
        # Never allow a host on that network or any new reference in the index.
        networks = content
        if historical and relative == "ui/test/base-sin-app.test.ts":
            networks = content.replace(b"dnsName: 'test" + b".ts.net'", b"")
        if any(net.lower() not in SAMPLE_NETWORKS for net in NETWORK.findall(networks)):
            return "possible personal network"
    if historical:
        return
    if b"\0" not in content[:8192] and PLACEHOLDER.search(content):
        return "unexpanded release placeholder"
    if relative == "desktop/package.json":
        try:
            feed = json.loads(content)["faro"]["updates"]
        except (ValueError, KeyError, TypeError):
            return "invalid update configuration"
        if not isinstance(feed, dict):
            return "invalid update configuration"
        if feed.get("repo") != "luumlabs/faro" or feed.get("repos") != ["luumlabs/faro"]:
            return "unexpected update source"


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args])


def read_object(git_process, oid, expected):
    git_process.stdin.write(oid + b"\n")
    git_process.stdin.flush()
    found, kind, size = git_process.stdout.readline().split()
    if kind != expected or found != oid:
        raise ValueError("unexpected Git object")
    data = git_process.stdout.read(int(size))
    if git_process.stdout.read(1) != b"\n":
        raise ValueError("incomplete Git object")
    return data


LOCAL_AUTHOR = re.compile(rb"^(?:author|committer) [^\n]*<[^>\n]*\.local(?:domain)?> ", re.M | re.I)


def check_history(reader, seen, errors):
    commits = git("rev-list", "HEAD", "--branches", "--remotes", "--tags").splitlines()
    local = 0
    for revision in commits:
        data = read_object(reader, revision, b"commit")
        local += bool(LOCAL_AUTHOR.search(data.partition(b"\n\n")[0]))
        label = "commit " + revision[:12].decode("ascii")
        if PRIVATE.search(data) or TOKEN.search(data):
            errors.append((label, "possible embedded credential in commit metadata or message"))
        # Scan complete snapshots including merge resolutions. The same bytes can become
        # sensitive at a different path. Report the commit, never the old name or contents.
        for entry in git("ls-tree", "--full-tree", "-rz", revision).split(b"\0"):
            if not entry:
                continue
            header, filename = entry.split(b"\t", 1)
            _, kind, oid = header.split()
            key = (filename, oid)
            if key in seen:
                continue
            seen.add(key)
            if kind != b"blob":
                errors.append((label, "external repository in history"))
                continue
            path = PurePosixPath(filename.decode("utf-8", "surrogateescape"))
            reason = inspect(path, read_object(reader, oid, kind), historical=True)
            if reason:
                errors.append((label, reason))
    print(f"Commits reviewed: {len(commits)}. Distinct file versions including the index: {len(seen)}.")
    if local:
        print(f"Commits with local author or committer metadata: {local}. Review before making history public.")


def inspect_edits(errors):
    """Also check non-ignored additions and unstaged edits. Never dereference a link."""
    root = Path(os.fsdecode(git("rev-parse", "--show-toplevel").removesuffix(b"\n"))).resolve()
    files = git("ls-files", "-z", "--full-name", "--modified", "--others", "--exclude-standard", "--", ":/")
    count = 0
    for filename in sorted(set(files.split(b"\0")) - {b""}):
        path = PurePosixPath(os.fsdecode(filename))
        item = root / path
        try:
            if item.parent.resolve() != item.parent:
                raise ValueError
            mode = item.lstat().st_mode
            if stat.S_ISLNK(mode):
                content = os.fsencode(os.readlink(item))
            elif stat.S_ISREG(mode):
                with os.fdopen(os.open(item, os.O_RDONLY | os.O_NOFOLLOW), "rb") as source:
                    content = source.read()
            else:
                raise ValueError
        except FileNotFoundError:
            continue  # Unstaged deletion. The staged version was checked independently.
        except (OSError, ValueError, RuntimeError):
            errors.append((repr(str(path)), "cannot verify working tree entry"))
            continue
        count += 1
        reason = inspect(path, content)
        if reason:
            errors.append((repr(str(path)), reason))
    print(f"Reviewed {count} additional working tree files.")


def check(history=False, worktree=False):
    if history and git("rev-parse", "--is-shallow-repository").strip() != b"false":
        print("Cannot verify history in a shallow repository.", file=sys.stderr)
        return True
    errors = []
    count = 0
    with subprocess.Popen(["git", "--no-replace-objects", "cat-file", "--batch"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as reader:
        # The index remains authoritative for the current update feed, including staged changes.
        staged = git("ls-files", "--stage", "--full-name", "-z", "--", ":/")
        seen = set()
        for entry in staged.split(b"\0"):
            if not entry:
                continue
            header, filename = entry.split(b"\t", 1)
            mode, oid, stage = header.split()
            path = PurePosixPath(filename.decode("utf-8", "surrogateescape"))
            if stage != b"0" or mode == b"160000":
                errors.append((repr(str(path)), "unresolved merge or external repository"))
                continue
            reason = inspect(path, read_object(reader, oid, b"blob"))
            if reason:
                errors.append((repr(str(path)), reason))
            seen.add((filename, oid))
            count += 1
        if history:
            check_history(reader, seen, errors)
        reader.stdin.close()
        if reader.wait():
            raise RuntimeError("git cat-file failed")
    if worktree:
        inspect_edits(errors)
    if not count:
        raise ValueError("no files to inspect")
    for label, reason in errors:
        print(f"{label} — {reason}", file=sys.stderr)
    print(f"Reviewed {count} indexed files. Findings {len(errors)}.")
    return bool(errors)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--history", action="store_true",
                        help="also check commits reachable from HEAD, local branches, remote-tracking branches and tags")
    parser.add_argument("--worktree", action="store_true",
                        help="also check unstaged edits and new files that are not ignored")
    sys.exit(check(**vars(parser.parse_args())))
