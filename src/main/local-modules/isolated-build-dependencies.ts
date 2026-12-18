import { parse } from 'yaml'

/** Packages whose resolved version must never differ from the running app's, and must resolve once. */
export const ISOLATED_BUILD_SINGLETON_PACKAGES: readonly string[] = [
  'react',
  'react-dom',
  'scheduler',
  'zustand',
  'electron'
]

const TOOLCHAIN_PATTERNS: readonly RegExp[] = [
  /^vite$/,
  /^electron-vite$/,
  /^rolldown(-.+)?$/,
  /^@rolldown\//,
  /^@vitejs\//,
  /^typescript$/,
  /^oxc(-.+)?$/,
  /^@oxc-/,
  /^electron-builder$/
]

const NATIVE_MARKER_PACKAGES: ReadonlySet<string> = new Set([
  'node-gyp',
  'node-gyp-build',
  'node-pre-gyp',
  '@mapbox/node-pre-gyp',
  'prebuild-install',
  'prebuildify',
  'node-addon-api',
  'nan',
  'bindings',
  'cmake-js'
])

const LIFECYCLE_SCRIPTS: readonly string[] = ['preinstall', 'install', 'postinstall', 'prepare']

const EXACT_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/

export type IsolatedBuildDependencyInputs = {
  installed: { packageJson: string; lockfile: string }
  candidate: { packageJson: string; lockfile: string }
  /** Entries are `name` or `name@version`. */
  approvedAdditions: string[]
}

export type IsolatedBuildDependencyVerdict = {
  allowed: boolean
  additions: { name: string; version: string }[]
  blockers: string[]
  requiresBuildApproval: string[]
}

type LockfileSummary = {
  versions: Map<string, Set<string>>
  nativeVersions: Set<string>
  nativeDependencies: Map<string, Set<string>>
}

type RootManifest = {
  specifiers: Map<string, string>
  scripts: Map<string, string>
  onlyBuilt: Set<string>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordEntries(value: unknown): [string, unknown][] {
  return isRecord(value) ? Object.entries(value) : []
}

/** Splits a pnpm v9 package key (`@scope/name@1.2.3(peer@1)`) into name and version. */
function splitPackageKey(key: string): { name: string; version: string } | null {
  const withoutPeers = key.includes('(') ? key.slice(0, key.indexOf('(')) : key
  const at = withoutPeers.lastIndexOf('@')
  if (at <= 0) {
    return null
  }
  return { name: withoutPeers.slice(0, at), version: withoutPeers.slice(at + 1) }
}

function addVersion(map: Map<string, Set<string>>, name: string, version: string): void {
  const existing = map.get(name)
  if (existing) {
    existing.add(version)
  } else {
    map.set(name, new Set([version]))
  }
}

function summarizeLockfile(text: string): LockfileSummary | null {
  let doc: unknown
  try {
    doc = parse(text)
  } catch {
    return null
  }
  if (!isRecord(doc)) {
    return null
  }
  const summary: LockfileSummary = {
    versions: new Map(),
    nativeVersions: new Set(),
    nativeDependencies: new Map()
  }
  for (const [key, entry] of recordEntries(doc.packages)) {
    const id = splitPackageKey(key)
    if (!id) {
      continue
    }
    addVersion(summary.versions, id.name, id.version)
    if (isRecord(entry) && (entry.requiresBuild === true || entry.gypfile === true)) {
      summary.nativeVersions.add(`${id.name}@${id.version}`)
    }
  }
  for (const [key, entry] of recordEntries(doc.snapshots)) {
    const id = splitPackageKey(key)
    if (!id) {
      continue
    }
    addVersion(summary.versions, id.name, id.version)
    if (!isRecord(entry)) {
      continue
    }
    const markers = new Set<string>()
    for (const section of [entry.dependencies, entry.optionalDependencies]) {
      for (const [depName] of recordEntries(section)) {
        if (NATIVE_MARKER_PACKAGES.has(depName)) {
          markers.add(depName)
        }
      }
    }
    if (markers.size > 0) {
      summary.nativeDependencies.set(`${id.name}@${id.version}`, markers)
    }
  }
  return summary
}

function readRootManifest(text: string): RootManifest | null {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(doc)) {
    return null
  }
  const specifiers = new Map<string, string>()
  for (const section of [doc.dependencies, doc.devDependencies, doc.optionalDependencies]) {
    for (const [name, spec] of recordEntries(section)) {
      if (typeof spec === 'string') {
        specifiers.set(name, spec)
      }
    }
  }
  const scripts = new Map<string, string>()
  for (const [name, body] of recordEntries(doc.scripts)) {
    if (typeof body === 'string') {
      scripts.set(name, body)
    }
  }
  const onlyBuilt = new Set<string>()
  const pnpm = isRecord(doc.pnpm) ? doc.pnpm : {}
  if (Array.isArray(pnpm.onlyBuiltDependencies)) {
    for (const item of pnpm.onlyBuiltDependencies) {
      if (typeof item === 'string') {
        onlyBuilt.add(item)
      }
    }
  }
  return { specifiers, scripts, onlyBuilt }
}

function isToolchain(name: string): boolean {
  return TOOLCHAIN_PATTERNS.some((pattern) => pattern.test(name))
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((item) => b.has(item))
}

function isApproved(approved: ReadonlySet<string>, name: string, version: string): boolean {
  return approved.has(name) || approved.has(`${name}@${version}`)
}

/**
 * Decides whether an isolated build may use a candidate dependency set. The installed set is the
 * default; any divergence needs an explicit approval, an exact pin and a pure package. Toolchain,
 * lifecycle-script and native changes are never allowed silently and surface in
 * `requiresBuildApproval`. Pure: callers read the files.
 */
export function evaluateIsolatedBuildDependencies(
  input: IsolatedBuildDependencyInputs
): IsolatedBuildDependencyVerdict {
  const blockers: string[] = []
  const requiresBuildApproval = new Set<string>()
  const additions: { name: string; version: string }[] = []

  const installedLock = summarizeLockfile(input.installed.lockfile)
  const candidateLock = summarizeLockfile(input.candidate.lockfile)
  const installedManifest = readRootManifest(input.installed.packageJson)
  const candidateManifest = readRootManifest(input.candidate.packageJson)
  if (!installedLock) {
    blockers.push('installed lockfile could not be parsed')
  }
  if (!candidateLock) {
    blockers.push('candidate lockfile could not be parsed')
  }
  if (!installedManifest) {
    blockers.push('installed package.json could not be parsed')
  }
  if (!candidateManifest) {
    blockers.push('candidate package.json could not be parsed')
  }
  if (!installedLock || !candidateLock || !installedManifest || !candidateManifest) {
    return { allowed: false, additions, blockers, requiresBuildApproval: [] }
  }

  const approved = new Set(input.approvedAdditions)
  const singletons = new Set(ISOLATED_BUILD_SINGLETON_PACKAGES)

  for (const script of LIFECYCLE_SCRIPTS) {
    if (candidateManifest.scripts.get(script) !== installedManifest.scripts.get(script)) {
      requiresBuildApproval.add(`package.json script "${script}" changed`)
    }
  }
  for (const name of candidateManifest.onlyBuilt) {
    if (!installedManifest.onlyBuilt.has(name)) {
      requiresBuildApproval.add(`${name} added to pnpm.onlyBuiltDependencies`)
    }
  }

  const names = [...candidateLock.versions.keys()].sort()
  for (const name of names) {
    const candidateVersions = candidateLock.versions.get(name) ?? new Set<string>()
    const installedVersions = installedLock.versions.get(name) ?? new Set<string>()
    const isSingleton = singletons.has(name)

    if (candidateVersions.size > 1 && installedVersions.size < 2) {
      blockers.push(
        `${name} resolves to multiple versions (${[...candidateVersions].sort().join(', ')}) in the candidate lockfile`
      )
    }
    if (isSingleton && candidateVersions.size > 1 && installedVersions.size >= 2) {
      blockers.push(`singleton ${name} resolves to multiple versions in the candidate lockfile`)
    }

    if (sameSet(candidateVersions, installedVersions)) {
      continue
    }
    if (isSingleton) {
      blockers.push(
        `singleton ${name} changed from ${[...installedVersions].sort().join(', ') || 'none'} to ${[...candidateVersions].sort().join(', ')}`
      )
      continue
    }

    const changed = [...candidateVersions].filter((version) => !installedVersions.has(version))
    for (const version of changed.sort()) {
      additions.push({ name, version })
      const label = `${name}@${version}`

      if (!isApproved(approved, name, version)) {
        blockers.push(`${label} is not approved`)
      }
      const specifier = candidateManifest.specifiers.get(name)
      if (specifier !== undefined && !EXACT_VERSION.test(specifier)) {
        blockers.push(`${name} is not pinned to an exact version (${specifier})`)
      }
      if (isToolchain(name)) {
        requiresBuildApproval.add(`${label} changes the build toolchain`)
      }
      if (candidateLock.nativeVersions.has(label)) {
        requiresBuildApproval.add(`${label} runs install scripts or builds native code`)
      }
      const markers = candidateLock.nativeDependencies.get(label)
      if (markers) {
        requiresBuildApproval.add(
          `${label} uses native build tooling (${[...markers].sort().join(', ')})`
        )
      }
      if (NATIVE_MARKER_PACKAGES.has(name)) {
        requiresBuildApproval.add(`${label} is a native build helper`)
      }
    }
  }

  return {
    allowed: blockers.length === 0 && requiresBuildApproval.size === 0,
    additions,
    blockers,
    requiresBuildApproval: [...requiresBuildApproval].sort()
  }
}
