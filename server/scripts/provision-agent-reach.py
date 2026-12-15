#!/usr/bin/env python3
"""Build the pinned Agent Reach runtime for this host. No system Python packages or browser sessions are used."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
from urllib.parse import unquote, urlsplit
from urllib.request import urlopen, Request

LOCK = Path(__file__).with_name("agent-reach.lock.json")
LAUNCHER = """#!/bin/sh
set -eu
runtime=${0%/*}/../python
export PYTHONNOUSERSITE=1 PYTHONSAFEPATH=1 PYTHONDONTWRITEBYTECODE=1
unset PYTHONPATH PYTHONHOME
: "${SSL_CERT_FILE:=$runtime/lib/python3.13/site-packages/certifi/cacert.pem}"
export SSL_CERT_FILE
exec "$runtime/bin/python3" -I -B -m agent_reach.cli "$@"
"""


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as data:
        for block in iter(lambda: data.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def download(record, cache):
    url, checksum = record["url"], record["sha256"]
    name = unquote(urlsplit(url).path.rsplit("/", 1)[-1])
    directory = cache / checksum
    directory.mkdir(parents=True, exist_ok=True)
    final = directory / name
    if final.is_file() and digest(final) == checksum:
        return final
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as temp:
        pending = Path(temp.name)
    try:
        with urlopen(Request(url, headers={"User-Agent": "Faro-runtime-builder/1"}), timeout=60) as source, pending.open("wb") as sink:
            shutil.copyfileobj(source, sink)
        if digest(pending) != checksum:
            raise ValueError("SHA-256 mismatch: " + name)
        pending.replace(final)
        return final
    finally:
        pending.unlink(missing_ok=True)


def smoke(runtime, home):
    env = {"HOME": str(home), "PATH": "/usr/bin:/bin", "LANG": "C", "PYTHONDONTWRITEBYTECODE": "1"}
    try:
        result = subprocess.check_output([str(runtime / "bin/agent-reach"), "channels"], env=env, cwd=home, timeout=15)
        assert {"web", "youtube", "reddit"} <= {row["name"] for row in json.loads(result)["channels"]}
        command = ("from importlib.metadata import version; import brotli, certifi, requests, yaml, yt_dlp; "
                   "from Cryptodome.Cipher import AES; assert len(AES.new(bytes(16), AES.MODE_ECB).encrypt(bytes(16))) == 16; "
                   "assert version('agent-reach') == '1.6.1'")
        subprocess.run([str(runtime / "python/bin/python3"), "-IBc", command], env=env, cwd=home, timeout=15, check=True)
    except (AssertionError, KeyError, ValueError) as exc:
        raise RuntimeError("Unexpected Agent Reach version or channel catalog") from exc


def build(destination, cache):
    machine = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64"}.get(platform.machine())
    target = f"{sys.platform}-{machine}"
    lock = json.loads(LOCK.read_text())
    if target not in lock["python"]:
        raise SystemExit("Unsupported Agent Reach runtime architecture: " + target)
    destination.parent.mkdir(parents=True, exist_ok=True)
    stamp = {"version": lock["agentReach"], "target": target, "lock_sha256": digest(LOCK)}
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".agent-reach-build-") as scratch:
        work = Path(scratch)
        home = work / "home"
        home.mkdir()
        if destination.exists() or destination.is_symlink():
            marker = destination / "faro-runtime.json"
            if not destination.is_symlink() and marker.is_file() and json.loads(marker.read_text()) == stamp:
                smoke(destination, home)
                return
            raise SystemExit("Destination occupied by another runtime; build into a fresh output directory")
        records = [lock["python"][target]] + [choices["all"] if "all" in choices else choices[target] for choices in lock["wheels"].values()]
        with ThreadPoolExecutor(max_workers=5) as pool:
            archive, *wheels = pool.map(lambda record: download(record, cache), records)
        runtime = work / "runtime"
        runtime.mkdir()
        # The archive is the checksum-pinned relocatable install tree, including its upstream licenses.
        with tarfile.open(archive) as files:
            if any(not (member.name == "python" or member.name.startswith("python/")) or ".." in Path(member.name).parts for member in files):
                raise ValueError("Unexpected Python archive layout")
        subprocess.run(["tar", "-xzf", str(archive), "-C", str(runtime)], check=True)
        interpreter = str(runtime / "python/bin/python3")
        env = {"HOME": str(home), "PATH": "/usr/bin:/bin", "LANG": "C", "PIP_CONFIG_FILE": os.devnull,
               "PYTHONDONTWRITEBYTECODE": "1", "PIP_DISABLE_PIP_VERSION_CHECK": "1", "PIP_NO_INPUT": "1"}
        pip = [interpreter, "-IBm", "pip"]
        subprocess.run([*pip, "install", "--no-index", "--no-deps", "--no-compile", "--no-cache-dir", "--no-warn-script-location", *map(str, wheels)],
                       check=True, cwd=home, env=env)
        subprocess.run([*pip, "check"], check=True, cwd=home, env=env)
        # Only the private relocatable entry point is used. Pip emitted build-path scripts and provenance URLs.
        site = runtime / "python/lib/python3.13/site-packages"
        for item in site.glob("*.dist-info/direct_url.json"):
            item.unlink()
        # The package installer is a build input; no runner needs pip, its vendored modules or entry points.
        for item in [site / "pip", *site.glob("pip-*.dist-info"), runtime / "python/lib/python3.13/ensurepip"]:
            if item.is_dir():
                shutil.rmtree(item)
        for item in (runtime / "python/bin").iterdir():
            if item.name not in {"python3", "python3.13"}:
                item.unlink()
        for item in (runtime / "python").rglob("__pycache__"):
            shutil.rmtree(item)
        (runtime / "bin").mkdir()
        launcher = runtime / "bin/agent-reach"
        launcher.write_text(LAUNCHER)
        launcher.chmod(0o755)
        shutil.copyfile(LOCK, runtime / "distribution-lock.json")
        shutil.copyfile(LOCK.parent.parent / "licenses/LICENSE-agent-reach-python.txt", runtime / "PYTHON-THIRD-PARTY-LICENSES.txt")
        (runtime / "faro-runtime.json").write_text(json.dumps(stamp) + "\n")
        smoke(runtime, home)
        runtime.rename(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--cache", type=Path, help="reusable downloads; every file is verified before extraction")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="faro-reach-download-") as scratch:
        build(args.destination.absolute(), args.cache.absolute() if args.cache else Path(scratch))
