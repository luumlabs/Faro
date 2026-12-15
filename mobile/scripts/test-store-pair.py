#!/usr/bin/env python3
"""Exercise the signed App Sandbox base over a private, loopback-only test tailnet."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import plistlib
import select
import subprocess
import sys
import tempfile
import time
import uuid

from linux_mobile_lab import ROOT, base_command, build_coordinator, channel, output, prepare_ios_client, wait_for


def read_code(desktop):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if not select.select([desktop.stdout], [], [], 1)[0]:
            continue
        line = desktop.stdout.readline().strip()
        if not line:
            break
        if line.startswith(b"PAIR faro://pair?d="):
            return line[5:].decode("ascii")
    raise RuntimeError("Sandboxed base did not join the disposable network.")


def quit_child(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=10)


def test(executable, template, scratch, stack):
    simctl, sim, device_type, log, destination, products, bundle = prepare_ios_client(template, scratch, stack, "app-store")
    with (products / "Debug-iphonesimulator/App.app/Info.plist").open("rb") as info:
        if plistlib.load(info)["FaroDistribution"] != "app-store":
            raise RuntimeError("Wrong distribution for iOS integration test")
    print("Store pairing · simulator ready", flush=True)
    build_coordinator(scratch, "darwin", "arm64")
    network = stack.enter_context(channel([str(scratch / "mobile-network"), str(scratch)], log))
    stack.callback(quit_child, network)
    wait_for(lambda: (scratch / "network.json").exists(), 10, "Test coordinator", network)
    port = json.loads((scratch / "network.json").read_text())["control"]
    message = "Faro Store QA " + str(uuid.uuid4())
    env = {"HOME": os.environ["HOME"], "PATH": "/usr/bin:/bin", "FARO_CHECK_CONTROL": str(port),
           "FARO_CHECK_MESSAGE": message}
    desktop = stack.enter_context(subprocess.Popen([str(executable)], cwd="/", env=env, bufsize=0,
                                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log))
    stack.callback(quit_child, desktop)
    code = read_code(desktop)
    print("Store pairing · sandboxed base on the private network", flush=True)

    def document(name):
        data = output(*simctl, "get_app_container", sim, bundle, "data")
        return Path(data) / "Documents" / name

    away = 10
    path = document("faro-linux-fixture.json")
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as fixture:
        json.dump({"code": code, "message": message, "controlPort": port, "backgroundSeconds": away,
                   "navigation": True, "sessions": True}, fixture)
    cmd = ["xcodebuild", "test-without-building", "-xctestrun", str(next(products.glob("*.xctestrun"))),
           "-destination", destination, "-parallel-testing-enabled", "NO", "-only-testing:StoreTests/LinuxBaseTests"]
    ios = stack.enter_context(subprocess.Popen(cmd, cwd=ROOT, stdout=log, stderr=log))
    stack.callback(quit_child, ios)
    for name, seconds in (("navigation", 140), ("sessions", 70)):
        wait_for(lambda: document(f"faro-{name}-visible").exists(), seconds, name, ios)
        document(f"faro-{name}-captured").touch()
        print(f"Store pairing · {name} reached", flush=True)
    wait_for(lambda: document("faro-linux-ready").exists(), 50, "Session drafts", ios)
    subprocess.run([*simctl, "launch", sim, "com.apple.Preferences"], stdout=log, check=True, timeout=20)
    time.sleep(away)
    subprocess.run([*simctl, "launch", sim, bundle], stdout=log, check=True, timeout=20)
    wait_for(lambda: document("faro-linux-sent").exists(), 40, "Send after return", ios)
    timings = json.loads(document("faro-linux-sent").read_text())
    base_command(desktop, "delivered")
    if ios.wait(timeout=50) != 0:
        raise RuntimeError("Pairing or revocation failed")
    if "testPairResumeAndSendToLinux]' passed" not in (scratch / "test.log").read_text(errors="replace"):
        raise RuntimeError("Missing XCTest success marker")
    base_command(desktop, "unpaired")
    text, _ = desktop.communicate(timeout=60)
    if desktop.returncode or b"one delivered message and revocation" not in text or "Faro MAS · passed".encode() not in text:
        raise RuntimeError("Base did not confirm delivery and revocation")
    print(f"PASS {device_type}, navigation, session drafts, {away}s away, one delivery, revoked. "
          f"Writable in {timings['writableMs']} ms, delivered in {timings['sentMs']} ms.", flush=True)


if __name__ == "__main__":
    # The scratch directory contains potentially sensitive test logs. Report
    # progress by phase and keep codes and private network data out of CI logs.
    with tempfile.TemporaryDirectory(prefix="faro-store-pair-") as folder, ExitStack() as stack:
        test(Path(sys.argv[1]).resolve(strict=True), sys.argv[2], Path(folder), stack)
