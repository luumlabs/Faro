#!/usr/bin/env bash
# Recover only Node and its two notices. Debian packages, tests and attestations belong to the new run.
set -euo pipefail
tag=${1:?Pass a published version tag}
dest=${2:?Pass a new directory for the verified runtime}
repo=${GITHUB_REPOSITORY:?}
current=${GITHUB_SHA:?}
arch=$(dpkg --print-architecture)
[[ "$arch" == amd64 || "$arch" == arm64 ]]
[[ "$tag" =~ ^v[0-9][0-9A-Za-z.+-]{0,63}$ && "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]
[[ "$current" =~ ^[0-9a-f]{40}$ && ! -e "$dest" && ! -L "$dest" && "$(git rev-parse HEAD)" == "$current" ]]
scratch=$(mktemp -d "$(dirname "$dest")/faro-verified-runtime.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT

gh api "repos/$repo/releases/tags/$tag" > "$scratch/release.json"
# Download by immutable asset ID, ignoring filenames on disk or a sibling desktop package.
read -r asset digest < <(python3 - "$scratch/release.json" "$tag" "$arch" <<'PYTHON'
import json, re, sys
with open(sys.argv[1]) as metadata:
    release = json.load(metadata)
if release['tag_name'] != sys.argv[2] or release['draft'] or not release['published_at']:
    raise SystemExit('Expected the published release for that tag')
name = r'faro-server_[0-9A-Za-z.+:-]+_' + re.escape(sys.argv[3]) + r'\.deb'
assets = [a for a in release['assets'] if a['state'] == 'uploaded' and re.fullmatch(name, a['name'])]
if len(assets) != 1:
    raise SystemExit('Expected exactly one published release server package for this architecture')
print(assets[0]['id'], assets[0]['digest'])
PYTHON
)
[[ "$asset" =~ ^[0-9]+$ && "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]

source_commit=$(gh api "repos/$repo/commits/$tag" --jq .sha)
[[ "$source_commit" =~ ^[0-9a-f]{40}$ ]]
relation=$(gh api "repos/$repo/compare/$source_commit...$current" --jq .status)
[[ "$relation" == ahead || "$relation" == identical ]]
git fetch --no-tags --depth=1 "https://github.com/$repo.git" "refs/tags/$tag"
[[ "$(git rev-parse 'FETCH_HEAD^{commit}')" == "$source_commit" ]]
# Compare trees, even in a shallow checkout. A change requires a fresh source build.
git diff --exit-code --quiet "$source_commit" "$current" -- .dockerignore .nvmrc server/deploy/Dockerfile server/deploy/node-runtime server/deploy/debian/build.sh || {
  echo 'The runtime or packaging recipe changed. Run without runtime_tag to build Node from source.' >&2
  exit 1
}

package="$scratch/server.deb"
gh api -H 'Accept: application/octet-stream' "repos/$repo/releases/assets/$asset" > "$package"
printf '%s  %s\n' "${digest#sha256:}" "$package" | sha256sum --check --status
gh attestation verify "$package" --repo "$repo" --source-digest "$source_commit" --source-ref refs/heads/main \
  --signer-workflow "$repo/.github/workflows/ci.yml" --signer-digest "$source_commit" \
  --predicate-type https://slsa.dev/provenance/v1 --deny-self-hosted-runners
[[ "$(dpkg-deb -f "$package" Package)" == faro-server && "$(dpkg-deb -f "$package" Architecture)" == "$arch" ]]
version=$(dpkg-deb -f "$package" Version)
[[ -n "$version" && "$version" != *'~'* ]]

# Copy ordinary members into fresh files at fixed paths. Nothing from the old app
# or its maintainer scripts is extracted, installed or executed.
mkdir "$scratch/runtime"
python3 - "$package" "$scratch/runtime" <<'PY'
import os, shutil, subprocess, sys, tarfile
from pathlib import Path

package, directory = sys.argv[1:]
files = {'./opt/faro/bin/node': ('node', 256 * 1024**2),
         './opt/faro/Node-LICENSE': ('Node-LICENSE', 16 * 1024**2),
         './opt/faro/OPENSSL-NOTICE': ('OPENSSL-NOTICE', 16 * 1024**2)}
seen = set()
with subprocess.Popen(['dpkg-deb', '--fsys-tarfile', package], stdout=subprocess.PIPE) as unpack:
    with tarfile.open(fileobj=unpack.stdout, mode='r|') as archive:
        for member in archive:
            if member.name not in files:
                continue
            name, limit = files[member.name]
            if not member.isfile() or name in seen or not 0 < member.size <= limit:
                raise ValueError('Invalid runtime member: ' + name)
            target = Path(directory, name)
            with archive.extractfile(member) as source, target.open('xb') as out:
                shutil.copyfileobj(source, out)
            os.chmod(target, 0o755 if name == 'node' else 0o644)
            seen.add(name)
    # Drain trailing tar padding before waiting for dpkg-deb to exit.
    while unpack.stdout.read(65536):
        pass
    if unpack.wait() or len(seen) != len(files):
        raise ValueError('Incomplete Debian runtime')
PY
"$scratch/runtime/node" server/deploy/node-runtime/verify.mjs "$arch" "$scratch/runtime"
mv -T -- "$scratch/runtime" "$dest"
echo "Reused verified $arch Node runtime from $tag ($source_commit)."
