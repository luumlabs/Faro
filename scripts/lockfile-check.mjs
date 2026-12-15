#!/usr/bin/env node
/*
 * Whether the installed node_modules are the ones package-lock.json names: every package at its path, with that name
 * and version (a platform-specific optional one may be missing on a different platform). node_modules is gitignored, so no diff ever
 * shows it; a version to publish (desktop/scripts/release-mac.sh) refuses one installed for another branch or left
 * behind by an older install. It checks package metadata without loading installed code.
 *
 *   node scripts/lockfile-check.mjs [<root>]    exit 0: they match; 1: what differs, on stderr
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

function runtimeLibc() {
  if (process.platform !== 'linux') return undefined
  const previous = process.report.excludeNetwork
  try {
    process.report.excludeNetwork = true
    const { header, sharedObjects } = process.report.getReport()
    if (header.glibcVersionRuntime) return 'glibc'
    if (sharedObjects.some(path => /(?:libc\.musl-|ld-musl-)/.test(path))) return 'musl'
  } finally {
    process.report.excludeNetwork = previous
  }
}

// npm accepts a single value or a list with exclusions for os, cpu and libc.
function matches(filter, current) {
  if (!filter) return true
  const values = Array.isArray(filter) ? filter : [filter]
  if (!current || values.includes(`!${current}`)) return false
  return (values.length === 1 && values[0] === 'any') || values.includes(current) || values.every(v => v.startsWith('!'))
}

/** What differs between the lockfile under `root` and what is installed there (empty: nothing). */
export function lockfileDifferences(root, host = { os: process.platform, cpu: process.arch, libc: runtimeLibc() }) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  if (!lock.packages || typeof lock.packages !== 'object') return ['package-lock.json has no "packages" (lockfileVersion 2 or later is needed)']
  const out = []
  for (const [path, entry] of Object.entries(lock.packages)) {
    // Workspaces have their own versioned lock entries, including the desktop app's release version.
    if (!path || entry.link) continue
    const file = join(root, path, 'package.json')
    if (!existsSync(file)) {
      // Require the matching native variant. General optional dependencies remain best-effort.
      const hostOptional = entry.optional && (entry.os || entry.cpu || entry.libc) &&
        matches(entry.os, host.os) && matches(entry.cpu, host.cpu) && matches(entry.libc, host.libc)
      if (!entry.optional || hostOptional) out.push(`${path}: not installed (the lockfile has ${entry.version})`)
      continue
    }
    let got
    try {
      got = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      out.push(`${path}: its package.json cannot be read`)
      continue
    }
    const name = entry.name ?? (path.includes('node_modules/') ? path.split('node_modules/').pop() : path.split('/').pop())
    if (got.name !== name) out.push(`${path}: is ${got.name ?? '(no name)'}, the lockfile has ${name}`)
    else if (entry.version && got.version !== entry.version) out.push(`${path}: is ${got.version}, the lockfile has ${entry.version}`)
  }
  return out
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = resolve(process.argv[2] ?? '.')
  const diff = lockfileDifferences(root)
  if (diff.length) {
    for (const d of diff.slice(0, 40)) console.error(`lockfile: ${d}`)
    if (diff.length > 40) console.error(`lockfile: … and ${diff.length - 40} more`)
    process.exit(1)
  }
  console.log('lockfile: node_modules is what package-lock.json names')
}
