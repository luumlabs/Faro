"""Build the npm used by Mac and Linux connectors from one reviewed dependency tree."""
import base64
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile


def read_json(file):
    return json.loads(file.read_text(encoding="utf-8"))


def install_source(archive, cli, recipe):
    # The official distribution includes a private node_modules that ignores
    # project overrides. Authenticate the archive before parsing it and never
    # extract those modules, even into the temporary build directory.
    digest = base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode()
    if "sha512-" + digest != recipe["npmCli"]["integrity"]:
        raise ValueError("npm CLI archive integrity mismatch")
    with tarfile.open(archive, "r:gz") as package:
        for item in package:
            path = PurePosixPath(item.name).relative_to("package")
            if "node_modules" in path.parts or item.isdir():
                continue
            if ".." in path.parts or not item.isfile():
                raise ValueError(f"Unexpected npm archive entry: {item.name}")
            target = cli / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with package.extractfile(item) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)
            target.chmod(0o755 if item.mode & 0o111 else 0o644)
    manifest = cli / "package.json"
    upstream = read_json(manifest)
    if (upstream["name"] != "npm" or upstream["version"] != recipe["npmCli"]["version"]
            or upstream["dependencies"].keys() != recipe["dependencies"].keys() | {"init-package-json"}):
        raise ValueError("Review the npm CLI version and direct dependencies")
    # Connectors use install/ci/exec, never npm's interactive project templates.
    # Keep the manifest in sync with the no-templates patch (GHSA-fc4x-77cm-c82f).
    upstream["bundleDependencies"].remove("init-package-json")
    upstream["dependencies"] = recipe["dependencies"]
    manifest.write_text(json.dumps(upstream, indent=2) + "\n", encoding="utf-8")


def checked_versions(recipe, lock):
    # Include nested copies. A top-level version check misses the modules
    # resolved by pacote, libnpmdiff or another transitive consumer.
    if lock["packages"][""]["dependencies"] != recipe["dependencies"]:
        raise ValueError("npm runtime manifest changed without a new lockfile")
    expected = {}
    for path, entry in lock["packages"].items():
        if not path:
            continue
        name = entry.get("name") or path.rsplit("node_modules/", 1)[-1]
        if name in ("promzard", "init-package-json"):
            raise ValueError(f"Unexpected npm template dependency: {path}")
        if (entry.get("inBundle") or not re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", entry.get("integrity", ""))
                or not entry.get("resolved", "").startswith("https://registry.npmjs.org/")):
            raise ValueError(f"Unverified npm dependency: {path}")
        if name in recipe["overrides"] and entry["version"] != recipe["dependencies"][name]:
            raise ValueError(f"Unexpected nested version of {name} at {path}")
        expected[path] = (name, entry["version"])
    return expected


def verify_modules(cli, expected):
    remaining = expected.copy()
    for manifest in (cli / "node_modules").rglob("package.json"):
        folder = manifest.parent
        if folder.parent.name != "node_modules" and not (
                folder.parent.name.startswith("@") and folder.parent.parent.name == "node_modules"):
            continue
        path = folder.relative_to(cli).as_posix()
        pkg = read_json(manifest)
        if remaining.pop(path, None) != (pkg["name"], pkg["version"]):
            raise ValueError(f"Unreviewed npm dependency: {path}")
    if remaining:
        raise ValueError(f"Missing npm dependencies: {sorted(remaining)}")


def bundle(manifests, destination):
    recipe = read_json(manifests / "package.json")
    expected = checked_versions(recipe, read_json(manifests / "package-lock.json"))
    version = recipe["npmCli"]["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Expected an exact npm CLI version")
    with tempfile.TemporaryDirectory(dir=destination.parent) as scratch:
        stage = Path(scratch)
        archive = stage / "npm.tgz"
        subprocess.run(["curl", "--disable", "--fail", "--silent", "--show-error", "--retry", "3",
                        "--proto", "=https", "--max-time", "120", "--output", str(archive),
                        f"https://registry.npmjs.org/npm/-/npm-{version}.tgz"], check=True)
        cli = stage / "cli"
        install_source(archive, cli, recipe)
        for filename in ("package.json", "package-lock.json"):
            shutil.copyfile(manifests / filename, stage / filename)
        subprocess.run(["npm", "ci", "--workspaces=false", "--ignore-scripts", "--no-bin-links",
                        "--include=optional", "--no-audit", "--no-fund"], cwd=stage, check=True)
        (stage / "node_modules").rename(cli / "node_modules")
        (cli / "node_modules/.package-lock.json").unlink(missing_ok=True)
        for change in ("tar8", "no-templates"):
            patch = manifests / f"npm-{version}-{change}.patch"
            subprocess.run(["patch", "-f", "-F", "0", "-p1", "-i", str(patch)], cwd=cli, check=True)
            shutil.copyfile(patch, cli / f"FARO-{change.upper()}.patch")
        verify_modules(cli, expected)
        cli.rename(destination)


if __name__ == "__main__":
    bundle(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
