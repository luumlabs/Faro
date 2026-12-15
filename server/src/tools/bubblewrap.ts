import { execFile } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { promisify } from 'node:util'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { xdgDirectory } from '../host-paths.ts'
import { faroPorts, protectedPaths, realPath, within, type SandboxPolicy } from './seatbelt.ts'

export const SANDBOX_NET = '/usr/lib/faro-server/sandbox-net'

// Start with an empty mount namespace. In particular, /etc, the host /tmp,
// /proc, /run (session buses and agents) and the person's home are not system libraries.
const system = [
  '/usr', '/bin', '/sbin', '/lib', '/lib64', '/opt/faro', '/etc/passwd', '/etc/group', '/etc/hosts',
  '/etc/alternatives', '/etc/services', '/etc/protocols', '/etc/nsswitch.conf', '/etc/localtime', '/etc/ld.so.cache', '/etc/ssl/certs', '/etc/ca-certificates',
  '/etc/pki/tls/certs', '/etc/os-release',
]
const reserved = ['/dev', '/proc', '/sys', '/run']
const stores = [
  '.pki', '.Xauthority', '.ICEauthority', '.local/share/keyrings', '.local/share/kwalletd', '.mozilla', '.thunderbird',
  '.claws-mail', 'Mail', '.config/geary', '.local/share/geary', '.cache/geary',
  '.config/geary-development', '.local/share/geary-development', '.cache/geary-development', '.local/share/evolution', '.local/share/akonadi', '.config/chromium', '.config/google-chrome',
  '.config/microsoft-edge', '.config/BraveSoftware', '.config/vivaldi', '.config/opera',
  '.config/google-chrome-beta', '.config/google-chrome-unstable', '.var/app', 'snap', '.librewolf', '.local/share/epiphany',
]
const communityStores = [
  '.config/Bitwarden', '.config/Slack', '.config/discord', '.config/Signal',
  '.local/share/TelegramDesktop', '.config/Code/User/globalStorage',
]

/** realpath resolves symlinks. A bind mount is another name on the same
 * filesystem and needs the same protection, including when it names a single file. */
export function mountAliases(paths: string[], mountinfo: string): string[] {
  if (!mountinfo) return paths
  const unescape = (p: string) => p.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)))
  const rows = mountinfo.trim().split('\n').map(line => {
    const [id, parent, device, root, target] = line.split(' ')
    if (!id || !parent || !device || !root || !target?.startsWith('/')) throw new Error('Invalid Linux mount table')
    return { id, parent, device, root: unescape(root), target: unescape(target) }
  })
  // The top mount is the one with no child mounted on the same target. Mount IDs
  // and listing order do not tell which filesystem currently covers another.
  const byId = new Map(rows.map(m => [m.id, m]))
  const covered = new Set(rows.filter(m => byId.get(m.parent)?.target === m.target && m.id !== m.parent).map(m => m.parent))
  function visible(m: typeof rows[number]): boolean {
    if (covered.has(m.id)) return false
    let child = m
    for (let parent = byId.get(child.parent); parent && parent !== child; parent = byId.get(child.parent)) {
      if (covered.has(parent.id) && child.target !== parent.target) return false
      child = parent
    }
    return true
  }
  const mounts = rows.filter(m => m.root.startsWith('/') && visible(m)).sort((a, b) => b.target.length - a.target.length)
  const hidden = new Set(paths)
  for (const path of paths) {
    const owner = mounts.find(m => within(path, m.target))
    if (!owner) throw new Error('Incomplete Linux mount table')
    const location = join(owner.root, relative(owner.target, path))
    for (const m of mounts) {
      if (m === owner || m.device !== owner.device) continue
      if (within(m.root, location)) hidden.add(m.target)
      else if (within(location, m.root)) hidden.add(join(m.target, relative(m.root, location)))
    }
  }
  return [...hidden]
}

/** Install mounts parent first. A holder of secrets is a private directory. Bind
 * its allowed children separately, so an absent secret created later stays hidden
 * too, and renaming the holder cannot move the protection off the host files. */
export function bubblewrapArgs(argv: string[], policy: SandboxPolicy, rootEntries = () => readdirSync('/')): string[] {
  if (policy.scope === 'home') throw new Error('The automatic Mac terminal requires Seatbelt')
  const home = policy.home ?? homedir()
  const config = xdgDirectory(process.env.XDG_CONFIG_HOME, join(home, '.config'))
  const share = xdgDirectory(process.env.XDG_DATA_HOME, join(home, '.local/share'))
  const cache = xdgDirectory(process.env.XDG_CACHE_HOME, join(home, '.cache'))
  const data = realPath(policy.dataDir)
  const env = process.env
  const privateStores = stores.concat(policy.thirdParty ? communityStores : [])
  const forbidden = [...reserved, join(config, 'faro'), join(home, 'Library/Application Support/Faro Server'),
    join(share, 'keyrings'), join(share, 'kwalletd'),
    ...privateStores.map(p => join(home, p)),
    ...privateStores.filter(p => p.startsWith('.config/')).map(p => join(config, p.slice(8))),
    ...privateStores.filter(p => p.startsWith('.cache/')).map(p => join(cache, p.slice('.cache/'.length))),
    ...privateStores.filter(p => p.startsWith('.local/share/')).map(p => join(share, p.slice('.local/share/'.length))),
    env.FARO_SERVER_KEY_FILE, env.FARO_SERVER_SOCKET, env.FARO_DESKTOP_SOCKET, env.FARO_WAYLAND_SOCKET, env.XDG_RUNTIME_DIR,
    env.XAUTHORITY, env.ICEAUTHORITY, env.GNUPGHOME,
    ...(policy.protect ?? [])].filter((p): p is string => !!p)
  const guarded = protectedPaths(policy.dataDir, home, forbidden, policy.thirdParty)
  const defaults = join(home, '.config')
  const moved = guarded.filter(p => within(p, defaults)).map(p => join(config, relative(defaults, p)))
  const topology = process.platform === 'linux' ? readFileSync('/proc/self/mountinfo', 'utf8') : ''
  const closed = mountAliases([...new Set([...guarded, ...moved, ...moved.map(realPath), join(share, 'faro'), ...forbidden])], topology)
  const uploads = [join(data, 'runtimes/subidas'), ...(policy.inner ?? []).map(x => join(realPath(x.path), 'subidas'))]
  const copies = policy.thirdParty ? mountAliases([...uploads, ...uploads.map(realPath)], topology) : []
  const mounts = new Map<string, { src: string; write: boolean }>()
  const links = new Map<string, string>()
  const privateDirs = new Set<string>()
  function expose(path: string, write: boolean, blocked: string[]) {
    if (blocked.some(p => within(path, p))) return
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return
    if (stat.isSymbolicLink()) { links.set(path, readlinkSync(path)); return }
    if (stat.isDirectory() && blocked.some(p => within(p, path))) {
      mounts.delete(path)
      privateDirs.add(path)
      for (const entry of readdirSync(path)) expose(join(path, entry), write, blocked)
    } else if (stat.isDirectory() || stat.isFile()) mounts.set(path, { src: path, write })
  }
  for (const path of system) expose(path, false, closed)
  // Seatbelt's general read permission includes ordinary documents. Keep access
  // to the person's files and attached volumes, with the same private stores removed.
  for (const path of [realPath(home), '/mnt', '/media']) {
    if (path !== '/') expose(path, false, [...closed, ...copies])
  }
  // An explicitly configured executable or script can also live outside /usr.
  // Ordinary inputs never reopen a protected subtree.
  for (const file of [argv[0], process.execPath, ...(policy.readable ?? [])]) {
    if (!file || !isAbsolute(file) || system.some(p => within(file, p))) continue
    const path = realPath(file)
    if (path === '/' || closed.some(p => within(path, p) || within(p, path))) continue
    expose(path, false, [...closed, ...copies])
    if (path !== file && !closed.some(p => within(file, p))) links.set(file, path)
  }
  // Resolver configuration is often a symlink into /run. Expose only its file.
  const resolver = '/etc/resolv.conf'
  const resolverFile = realPath(resolver)
  if (existsSync(resolver) && !closed.some(p => p !== '/run' && within(resolverFile, p))) mounts.set('/etc/resolv.conf', { src: resolverFile, write: false })
  const immutable = mountAliases([...system, '/etc', '/boot', '/snap'], topology)
  const writable = [...(policy.writable ?? [])]
  if (policy.confineWrites === false) {
    // A bundled connector can work in the person's home, attached disks and
    // other non-system locations. The base and credential stores stay closed.
    for (const name of rootEntries()) {
      const root = join('/', name)
      if (!['/home', '/root', '/var', '/tmp', '/lost+found'].includes(root) && !immutable.includes(root)) writable.push(root)
    }
    writable.push(home)
  }
  for (const path of writable) {
    const root = realPath(path)
    const temporary = ['/tmp', '/var/tmp'].filter(p => within(p, root))
    if (root !== '/') expose(root, true, [...closed, ...copies, ...immutable, ...temporary])
  }
  // Only Faro's designated subdirectories may reopen part of the data mount.
  // Resolve the data root itself (it can live on another disk), but never follow
  // a connector's symlink from one of these exceptions into a sibling store.
  for (const grant of [...(policy.inner ?? []), { path: policy.workDir, write: true }]) {
    const path = realPath(grant.path)
    const absolute = resolve(grant.path)
    const expected = within(absolute, resolve(policy.dataDir)) ? join(data, relative(resolve(policy.dataDir), absolute)) : absolute
    const guards = closed.filter(p => p !== data)
    if (path !== expected || path === '/' || path === realPath(home) || path === data || within(data, path) || guards.some(p => within(path, p))) throw new Error('Invalid Linux sandbox grant')
    expose(path, grant.write, [...guards, ...copies])
  }
  const args: string[] = []
  const paths = new Set([...privateDirs, ...mounts.keys(), ...links.keys()])
  for (const path of [...paths].sort()) {
    const bind = mounts.get(path)
    if (bind) args.push(bind.write ? '--bind' : '--ro-bind', bind.src, path)
    else if (links.has(path)) args.push('--symlink', links.get(path)!, path)
    else args.push('--tmpfs', path)
  }
  for (const path of privateDirs) args.push('--remount-ro', path)
  args.push('--remount-ro', '/', '--', SANDBOX_NET, 'inside', policy.network, ...argv)
  return [String(process.pid), policy.network, (policy.ports ?? faroPorts()).join(','), String(policy.callbackPort ?? 0), ...args]
}

export async function runProbe(run: (args: string[], cwd: string) => Promise<unknown> =
  (args, cwd) => promisify(execFile)(SANDBOX_NET, args, { env: {}, cwd, timeout: 10_000, killSignal: 'SIGKILL' })) {
  const home = realPath(await mkdtemp(join(tmpdir(), 'faro-sandbox-probe-')))
  try {
    const dataDir = join(home, 'data')
    const workDir = join(dataDir, 'work')
    await mkdir(workDir, { recursive: true })
    const args = bubblewrapArgs([SANDBOX_NET, 'probe-peer'], { home, dataDir, workDir, network: 'local', thirdParty: true })
    args[1] = 'probe'
    await run(args, workDir)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

export function probeBubblewrap(run: () => Promise<void> = runProbe, now = () => performance.now()) {
  let ok = false, next = 0, retry = 1000, diagnostic = ''
  let pending: Promise<boolean> | undefined
  let timer: NodeJS.Timeout | undefined
  function check() {
    if (pending) return pending
    if (now() < next) return Promise.resolve(ok)
    clearTimeout(timer)
    pending = Promise.resolve().then(run).then(() => true, (error: Error & { stderr?: string; code?: string }) => {
      diagnostic = String(error.stderr?.trim() || error.code || error.message).slice(-1000)
      return false
    }).then(result => {
      ok = result
      next = now() + (ok ? 60_000 : retry)
      if (!ok) timer = setTimeout(() => { void check() }, retry).unref()
      retry = ok ? 1000 : Math.min(60_000, retry * 2)
      pending = undefined
      return ok
    })
    return pending
  }
  return {
    check,
    diagnostic() { return ok ? '' : diagnostic },
    available() { void check(); return ok },
    // An ordinary payload error can look like a broken launcher (the MCP SDK
    // reports both as a closed pipe). Confirm independently before changing health.
    launchFailed(error?: unknown) {
      if (ok) next = 0
      if (error instanceof Error) {
        const { path, code } = error as NodeJS.ErrnoException
        if ((path === SANDBOX_NET && ['ENOENT', 'EACCES', 'ENOEXEC'].includes(code ?? '')) ||
          path === '/proc/self/mountinfo' || /^(Invalid|Incomplete) Linux mount table$/.test(error.message)) {
          ok = false
          diagnostic = error.message
        }
      }
      void check()
    },
  }
}
export const linuxSandbox = probeBubblewrap()
