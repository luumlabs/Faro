"""Stage the pinned npm CLI and its reviewed dependency updates inside the Mac app."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def bundle(manifests, destination):
    # npm itself distributes a private node_modules. Overrides in Faro's workspace
    # do not update that tree. Keep its replacements and their dependencies together
    # so resolution from a patched package cannot pick an older npm-bundled module.
    dependencies = json.loads((manifests / "package.json").read_text())["dependencies"]
    with tempfile.TemporaryDirectory(dir=destination.parent) as scratch:
        stage = Path(scratch)
        for filename in ("package.json", "package-lock.json"):
            shutil.copyfile(manifests / filename, stage / filename)
        subprocess.run(["npm", "ci", "--workspaces=false", "--ignore-scripts", "--no-audit", "--no-fund"],
                       cwd=stage, check=True)
        modules = stage / "node_modules"
        cli = stage / "cli"
        (modules / "npm").rename(cli)
        # npm ci verified the upstream tarball against package-lock. Select its
        # exact patch and retain a copy of the changes alongside the original licenses.
        npm_version = json.loads((cli / "package.json").read_text())["version"]
        patch = manifests / f"npm-{npm_version}-tar8.patch"
        subprocess.run(["patch", "-f", "-F", "0", "-p1", "-i", str(patch)], cwd=cli, check=True)
        shutil.copyfile(patch, cli / "FARO-TAR8.patch")
        shutil.rmtree(modules / ".bin", ignore_errors=True)
        (modules / ".package-lock.json").unlink(missing_ok=True)
        patches = cli / "faro-dependencies" / "node_modules"
        patches.parent.mkdir()
        modules.rename(patches)
        for name, version in dependencies.items():
            if name == "npm":
                continue
            replacement = patches / name
            original = cli / "node_modules" / name
            if json.loads((replacement / "package.json").read_text())["version"] != version or not original.is_dir():
                raise ValueError(f"Review npm dependency {name} before packaging")
            shutil.rmtree(original)
            original.symlink_to(os.path.relpath(replacement, original.parent), target_is_directory=True)
        cli.rename(destination)


if __name__ == "__main__":
    bundle(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve())
