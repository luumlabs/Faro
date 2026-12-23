#!/usr/bin/env python3
"""Exercise the server and guest build-context filters with synthetic files and real BuildKit."""
import io
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile


ROOT = Path(__file__).resolve().parents[2]


def check(context, dockerfile, required, unrelated):
    with tempfile.TemporaryDirectory() as temporary:
        stage = Path(temporary)
        for name in (*required, *unrelated):
            target = stage / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("Synthetic Faro build input\n")

        recipe = stage / dockerfile
        recipe.parent.mkdir(parents=True, exist_ok=True)
        recipe.write_text("FROM scratch\nCOPY . /\n")
        # Docker prefers a recipe-specific filter over the one at the context root.
        for name in (".dockerignore", dockerfile + ".dockerignore"):
            if (context / name).is_file():
                shutil.copyfile(context / name, stage / name)

        archive = subprocess.check_output([
            "docker", "buildx", "build", "--progress=quiet", "--network=none",
            "--output=type=tar,dest=-", "--file", dockerfile, ".",
        ], cwd=stage)
        with tarfile.open(fileobj=io.BytesIO(archive)) as result:
            visible = {str(Path(entry.name)) for entry in result if not entry.isdir()}

        if visible != set(required):
            raise RuntimeError(f"{dockerfile}: missing {sorted(set(required) - visible)}, "
                               f"unexpected {sorted(visible - set(required))}")
        print(f"{dockerfile}: verified {len(required)} inputs and excluded {len(unrelated)} local files.")


if __name__ == "__main__":
    check(ROOT, "server/deploy/Dockerfile", [
        "server/deploy/node-runtime/install-dist.sh", "server/deploy/node-runtime/node-binaries.sha256",
        "desktop/npm-runtime/package.json", "desktop/npm-runtime/package-lock.json",
        "desktop/npm-runtime/npm-11.21.3-no-templates.patch",
        "desktop/npm-runtime/npm-11.21.3-tar8.patch", "desktop/scripts/bundle-npm.py",
        "shared/i18n.ts", "shared/visual-payload.ts",
        "package.json", "ui/src/main.tsx", "ui/src/styles/base.css", "ui/tsconfig.json",
        "ui/src/api/voice-capture.js", "ui/src/art/ink-tooth.png", "ui/src/art/settings-stamps.svg", "ui/src/art/costa-firme.webp",
        "ui/src/styles/fonts/inter-latin-wght-normal.woff2", "ui/src/styles/fonts/OFL-Inter.txt", "ui/public/faro-beacon-light.webp",
        "mobile/plugins/faro-secure/package.json", "desktop/build/icon.png", "native/tsnet/main.go", "native/tsnet/signin/signin.go",
        "native/tsnet/sandbox-net/streams.go", "native/tsnet/sandbox-net/main_linux.go", "native/tsnet/sandbox-net/isolation_linux.go",
        "native/tsnet/sandbox-net/probe_linux.go", "native/tsnet/sandbox-net/internal/networkpolicy/policy.go",
        "server/deploy/debian/faro-sandbox.socket", "server/deploy/debian/faro-sandbox@.service", "server/deploy/debian/sandbox-ns.c", "server/deploy/debian/faro-sandbox.apparmor", "server/deploy/debian/preinst", "server/deploy/debian/postinst", "server/deploy/debian/prerm", "server/deploy/debian/postrm",
        "server/tsconfig.json", "server/mcp/tsconfig.json", "server/src/main.ts",
        "server/src/services/connectors.json", "server/licenses/packages.json",
        "server/src/tools/data/swift-book-6.4.json", "server/licenses/swift-book/LICENSE.txt",
        "server/licenses/swift-book/NOTICE.txt",
        "server/deploy/debian/build.sh", "server/deploy/linux-dependencies.json",
        "server/scripts/prepare-linux-dependencies.mjs", "scripts/licenses.mjs",
        "server/scripts/provision-agent-reach.py", "server/scripts/agent-reach.lock.json",
    ], [
        "desktop/npm-runtime/.npmrc", "desktop/npm-runtime/dev.tar.gz", "desktop/npm-runtime/extra.patch",
        ".env", "ui/.env.local", "ui/test/local.test.ts", "ui/public/.draft.webp", "native/tsnet/signin/signin_test.go", "native/tsnet/androidclient/node.go",
        "mobile/ios/App/Signing.local.xcconfig", "mobile/build/sample.ipa",
        "desktop/build/debug.log", "native/tsnet/bin/local-test", "server/.env",
        "server/agent-reach/data/private.json", "server/build/vendor/sample.log", "server/mcp/proton/dist/index.mjs",
        "native/tsnet/sandbox-net/streams_test.go", "native/tsnet/sandbox-net/isolation_linux_test.go", "native/tsnet/sandbox-net/internal/networkpolicy/policy_test.go",
        "native/tsnet/sandbox-net/sandbox-net", "server/test/local.txt", "server/src/debug.log", "server/src/.draft.ts", "server/src/.drafts/work.ts",
        "server/src/tools/data/private.json", "server/licenses/swift-book/temp.txt",
        "server/src/node_modules/example/index.ts", "mobile/plugins/faro-secure/build/output",
        "server/deploy/debian/tmp/local-output.log",
    ])
    check(ROOT / "server/deploy/desktop", "Dockerfile",
          ["bridge.py", "desktop_session.py", "session.sh"],
          [".env", "macos_guest.py", "local-session.log", "__pycache__/bridge.pyc",
           "local/bridge.py"])
