#!/usr/bin/env bash
# Installs the packages on a CI machine. npm leaves out, without a word, an optional one that did not download, and every
# native part is optional: with something missing it installs again, and what is missing the second time is an error.
# (Run 51539888612: the macOS job went on without the bundler's native part, and three later steps failed for it.)
set -euo pipefail
npm ci "$@"
node scripts/lockfile-check.mjs && exit 0
npm ci "$@"
node scripts/lockfile-check.mjs
