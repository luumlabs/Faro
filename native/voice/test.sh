#!/bin/zsh
# Exercise stream framing and recognition lifecycle without opening a microphone or asking macOS for access.
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
swiftc -target arm64-apple-macos14.0 CompanionSpeech.swift tests/main.swift -o "$tmp/speech-tests"
"$tmp/speech-tests"
python3 - "$tmp/speech-tests" <<'PY'
import json, select, struct, subprocess, sys

with subprocess.Popen([sys.argv[1], "--pipe"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as process:
    def check(expected):
        assert select.select([process.stdout], [], [], 3)[0], "speech pipe timed out"
        assert json.loads(process.stdout.readline()) == expected
    try:
        check({"ready": True, "onDevice": True})
        for _ in range(2):
            process.stdin.write(struct.pack("<I", 5120) + bytes([0, 4]) * 2560)
            check({"partial": "live"})
            process.stdin.write(struct.pack("<I", 0))
            check({"final": "done"})
        process.stdin.close()
        assert process.wait(timeout=3) == 0 and not process.stdout.read()
    finally:
        if process.poll() is None:
            process.kill()
print("Synthetic speech pipe checks passed")
PY
