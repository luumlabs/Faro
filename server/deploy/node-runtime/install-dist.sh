#!/bin/sh
# Bootstrap the build with the official Node.js binary for this Debian architecture.
set -eu
case "$(dpkg --print-architecture)" in
  amd64) platform=linux-x64 ;;
  arm64) platform=linux-arm64 ;;
  *) echo 'Unsupported Node.js architecture.' >&2; exit 1 ;;
esac
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl libatomic1 libstdc++6 xz-utils
rm -rf /var/lib/apt/lists/*
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
awk -v platform="$platform" '$2 ~ ("-" platform "[.]tar[.]xz$")' /recipe/node-binaries.sha256 > checksum
test "$(wc -l < checksum)" -eq 1
read -r _ archive < checksum
version=${archive#node-}
version=${version%-$platform.tar.xz}
curl --fail --silent --show-error --location --retry 3 --proto '=https' --proto-redir '=https' \
  --output "$archive" "https://nodejs.org/dist/$version/$archive"
sha256sum --check --status checksum
tar --no-same-owner -xJf "$archive" --strip-components=1 -C /usr/local
test "$(node --version)" = "$version"
