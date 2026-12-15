#!/usr/bin/env python3
"""Prepare or verify the Mac App Store bundle. Never install or upload it."""
import argparse
from datetime import datetime
import filecmp
from hashlib import sha1
import json
from pathlib import Path
import plistlib
import re
import shutil
import stat
import subprocess

BUNDLE = "com.luumlabs.faro"
VERSION = "1.0"
SEC = "com.apple.security."


def require(check, message):
    if not check:
        raise ValueError(message)


def unique(values, name):
    require(len(values) == 1, f"Expected one matching {name}, found {len(values)}")
    return values[0]


def distribution_identity(profile, identities, now):
    team = unique(profile.get("TeamIdentifier", []), "profile team")
    require(re.fullmatch("[A-Z0-9]{10}", team), "Invalid team identifier")
    require(profile.get("Platform") == ["OSX"], "A macOS profile is required")
    require(profile.get("ExpirationDate", datetime.min) > now, "Expired profile")
    require(profile.get("CreationDate", datetime.max) <= now, "Profile not yet valid")
    require("ProvisionedDevices" not in profile and not profile.get("ProvisionsAllDevices"), "Expected an App Store profile")
    require(profile.get("ApplicationIdentifierPrefix") == [team], "Wrong application prefix")
    rights = profile.get("Entitlements", {})
    require(rights.get("com.apple.application-identifier") == f"{team}.{BUNDLE}", "Wrong application")
    require(rights.get("com.apple.developer.team-identifier") == team, "Wrong team")
    require(not any(rights.get(k) for k in ("get-task-allow", SEC + "get-task-allow")), "Debuggable profile")
    # security find-identity and codesign select the certificate by its SHA-1 fingerprint.
    cert = unique(profile.get("DeveloperCertificates", []), "distribution certificate")
    fingerprint = sha1(cert).hexdigest().upper()
    matches = [(key, label) for key, label in identities if label.endswith(f" ({team})")]
    unique([label for key, label in matches if key == fingerprint and label.startswith("Apple Distribution: ")],
           "Apple Distribution identity for the profile")
    installer = unique([label for _, label in matches if label.startswith(
        ("3rd Party Mac Developer Installer: ", "Mac Installer Distribution: "))], "Mac Installer Distribution identity")
    return team, fingerprint, installer


def entitlements(team, bundle, store):
    rights = {SEC + "app-sandbox": True, SEC + "cs.allow-jit": True,
              SEC + "application-groups": [f"{team}.{bundle}"],
              SEC + "network.client": True, SEC + "network.server": True,
              SEC + "device.audio-input": True, SEC + "files.user-selected.read-write": True}
    if store:
        rights["com.apple.developer.team-identifier"] = team
        rights["com.apple.application-identifier"] = f"{team}.{bundle}"
    return rights


def prepare(work, app, preview):
    ids = subprocess.check_output(["security", "find-identity", "-v"], text=True)
    identities = re.findall(r'\b([A-F0-9]{40}) "([^"\n]+)"', ids)
    if preview:
        identity = subprocess.check_output(["desktop/scripts/signing-identity.sh"], text=True).strip()
        label = unique([name for key, name in identities if key == identity], "local Mac identity")
        team = label.split("(")[-1].rstrip(")")
        require(re.fullmatch("[A-Z0-9]{10}", team), "No preview signing team")
    else:
        profile = app / "Contents/embedded.provisionprofile"
        decoded = subprocess.check_output(["security", "cms", "-D", "-i", str(profile)])
        team, identity, installer = distribution_identity(plistlib.loads(decoded), identities, datetime.utcnow())
        (work / "installer").write_text(installer)
    (work / "identity").write_text(identity)
    bundle = BUNDLE + ".preview" if preview else BUNDLE
    (work / "app.plist").write_bytes(plistlib.dumps(entitlements(team, bundle, not preview)))
    for name in ("child", "helper"):
        rights = {SEC + "app-sandbox": True, SEC + "inherit": True}
        if name == "child":
            rights[SEC + "cs.allow-jit"] = True
        (work / (name + ".plist")).write_bytes(plistlib.dumps(rights))

    info = app / "Contents/Info.plist"
    data = plistlib.loads(info.read_bytes())
    # Keep the real compiler and SDK fields of the pinned Electron build.
    for key in list(data):
        if key.endswith("UsageDescription") or key == "ElectronAsarIntegrity":
            del data[key]
    now = datetime.utcnow()
    build = f"{(now - datetime(2020, 1, 1)).days}.{now.hour}.{now.minute}"
    require(re.fullmatch(r"[1-9]\d{0,3}\.\d{1,2}\.\d{1,2}", build), "Invalid bundle version")
    data.update(CFBundleName=app.stem, CFBundleDisplayName=app.stem, CFBundleExecutable="Faro",
                CFBundleIdentifier=bundle, CFBundleShortVersionString=VERSION, CFBundleVersion=build,
                CFBundleIconFile="icon.icns", CFBundleIconName="AppIcon", CFBundleDevelopmentRegion="en",
                LSApplicationCategoryType="public.app-category.productivity", LSMinimumSystemVersion="14.0",
                ElectronTeamID=team)
    descriptions = {
        "en": {
            "NSMicrophoneUsageDescription": "Record a voice note or dictate a message for Faro to transcribe.",
            "NSSpeechRecognitionUsageDescription": "Turn your dictation into text on this Mac.",
            "NSLocalNetworkUsageDescription": "Connect to a model server you select on your local network.",
        },
        "es": {
            "NSMicrophoneUsageDescription": "Graba una nota de voz o dicta un mensaje para que Faro lo transcriba.",
            "NSSpeechRecognitionUsageDescription": "Convierte el dictado en texto en esta Mac.",
            "NSLocalNetworkUsageDescription": "Conecta con el servidor de modelos que elijas en tu red local.",
        },
    }
    data.update(descriptions["en"])
    info.write_bytes(plistlib.dumps(data))
    res = app / "Contents/Resources"
    for lang, strings in descriptions.items():
        folder = res / f"{lang}.lproj"
        folder.mkdir(exist_ok=True)
        (folder / "InfoPlist.strings").write_bytes(plistlib.dumps(strings, fmt=plistlib.FMT_BINARY))

    for helper in (app / "Contents/Frameworks").glob("Electron Helper*.app"):
        h_info = helper / "Contents/Info.plist"
        h = plistlib.loads(h_info.read_bytes())
        name = helper.stem.replace("Electron", app.stem, 1)
        suffix = name.removeprefix(app.stem + " Helper").strip(" ()").lower() or "main"
        binary = helper / "Contents/MacOS" / helper.stem
        require(binary.is_file() and not binary.is_symlink(), "Unexpected Electron helper layout")
        binary.rename(binary.with_name(name))
        h.update(CFBundleName=name, CFBundleDisplayName=name, CFBundleExecutable=name,
                 CFBundleIdentifier=f"{bundle}.helper.{suffix}", CFBundleVersion=build,
                 CFBundleShortVersionString=VERSION)
        h_info.write_bytes(plistlib.dumps(h))
        helper.rename(helper.with_name(name + ".app"))
    package = {"name": "faro-desktop", "version": VERSION, "productName": app.stem, "main": "dist/main.cjs",
               "faro": {"build": int(now.strftime("%y%m%d%H%M")), **({"variant": "Preview"} if preview else {})}}
    (work / "app/package.json").write_text(json.dumps(package))
    print(f"Faro {VERSION} ({build}) · {bundle}")


def compare_payload(original, unpacked):
    """Compare paths, POSIX modes, symlink targets and bytes without following framework links."""
    def tree(root):
        result = {}
        for path in root.rglob("*"):
            key = path.relative_to(root)
            mode = path.lstat().st_mode
            if stat.S_ISLNK(mode):
                # Aliases in a framework must remain aliases after installation.
                require(path.resolve(strict=True).is_relative_to(root), f"Escaping symlink at {key}")
                result[key] = (mode, path.readlink())
            elif stat.S_ISREG(mode):
                result[key] = (mode, path.stat().st_size)
            else:
                require(stat.S_ISDIR(mode), f"Unexpected special file at {key}")
                result[key] = (mode, None)
        return result

    left, right = tree(original), tree(unpacked)
    require(left.keys() == right.keys(), "Installer changed the bundle file list")
    for key, (mode, size) in left.items():
        require((mode, size) == right[key], f"Installer changed mode, size or link at {key}")
        if stat.S_ISREG(mode):
            require(filecmp.cmp(original / key, unpacked / key, shallow=False), f"Installer changed {key}")
    print(f"Compared {len(left)} entries in the expanded installer")


def verify(work, app, preview):
    if app != work / "Faro.app":
        compare_payload(work / "Faro.app", app)
    subprocess.run(["codesign", "--verify", "--strict", "--deep", str(app)], check=True)
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    expected = BUNDLE + ".preview" if preview else BUNDLE
    require(info["CFBundleIdentifier"] == expected and info["CFBundleShortVersionString"] == VERSION,
            "Unexpected package identity")
    require((app / "Contents/embedded.provisionprofile").is_file() == (not preview), "Profile mismatch")
    require(not (app / "Contents/Library/LoginItems").exists(), "Unexpected login helper")
    helpers = list((app / "Contents/Frameworks").glob("*.app"))
    require(len(helpers) >= 3 and all(p.stem.startswith(info["CFBundleName"] + " Helper") for p in helpers), "Missing helpers")
    res = app / "Contents/Resources"
    require(not any((res / p).exists() for p in ["qa", "app", "LockedUse", "server/agent-reach", "node/lib/node_modules/npm"]),
            "Unexpected test or direct-download resources")
    binaries = list((res / "bin").iterdir())
    require({p.name for p in binaries} == {"faro-tsnet", "faro-auth", "faro-voice", "faro-writing"}, "Unexpected command set")
    # Match the certificate itself. A team can have multiple distribution identities.
    fingerprint = (work / "identity").read_text()
    requirement = f'anchor apple generic and certificate leaf = H"{fingerprint}"'
    subprocess.run(["codesign", "--verify", "--strict", "-R=" + requirement, str(app)], check=True)
    for part in [app, *helpers, *binaries, res / "node/bin/node"]:
        role = "app" if part == app else "helper" if part in binaries else "child"
        sig = subprocess.check_output(["codesign", "-d", "--entitlements", "-", "--xml", str(part)], stderr=subprocess.DEVNULL)
        require(plistlib.loads(sig) == plistlib.loads((work / (role + ".plist")).read_bytes()), f"Unexpected entitlements in {part.name}")
        details = subprocess.check_output(["codesign", "-dv", str(part)], stderr=subprocess.STDOUT, text=True)
        require("TeamIdentifier=" + info["ElectronTeamID"] in details, "Signing team mismatch")
        if part != app:
            subprocess.run(["codesign", "--verify", "--strict", "-R=" + requirement, str(part)], check=True)
    require((res / "Assets.car").stat().st_size > 0 and (res / "icon.icns").is_file(), "Missing icon")
    if not preview:
        require((app / "Contents/embedded.provisionprofile").read_bytes() == (work / "profile").read_bytes(),
                "Packaged profile changed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=["prepare", "verify"])
    parser.add_argument("work", type=Path)
    parser.add_argument("app", type=Path)
    parser.add_argument("--preview", action="store_true")
    args = parser.parse_args()
    if args.operation == "prepare" and not args.preview:
        shutil.copyfile(args.work / "profile", args.app / "Contents/embedded.provisionprofile")
    (prepare if args.operation == "prepare" else verify)(args.work, args.app, args.preview)
