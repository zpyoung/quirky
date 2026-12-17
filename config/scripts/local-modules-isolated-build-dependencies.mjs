import { readFileSync } from 'node:fs'
import path from 'node:path'
import { IsolatedBuildRefusal } from './local-modules-isolated-build-refusal.mjs'

const SINGLETON_PACKAGES = ['react', 'react-dom', 'scheduler', 'zustand', 'electron']
const TOOLCHAIN_PATTERNS = [
  /^vite$/u,
  /^electron-vite$/u,
  /^rolldown(-.+)?$/u,
  /^@rolldown\//u,
  /^@vitejs\//u,
  /^typescript$/u,
  /^oxc(-.+)?$/u,
  /^@oxc-/u,
  /^electron-builder$/u
]
const NATIVE_MARKER_PACKAGES = new Set([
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
const LIFECYCLE_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare']
const EXACT_VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/u
const DEPENDENCY_FILES = { packageJson: 'package.json', lockfile: 'pnpm-lock.yaml' }

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordEntries(value) {
  return isRecord(value) ? Object.entries(value) : []
}

function splitPackageKey(key) {
  const withoutPeers = key.includes('(') ? key.slice(0, key.indexOf('(')) : key
  const at = withoutPeers.lastIndexOf('@')
  return at <= 0 ? null : { name: withoutPeers.slice(0, at), version: withoutPeers.slice(at + 1) }
}

function addVersion(map, name, version) {
  const existing = map.get(name)
  if (existing) {
    existing.add(version)
  } else {
    map.set(name, new Set([version]))
  }
}

function summarizeLockfile(text, parseYaml) {
  let doc
  try {
    doc = parseYaml(text)
  } catch {
    return null
  }
  if (!isRecord(doc)) {
    return null
  }
  const summary = { versions: new Map(), nativeVersions: new Set(), nativeDependencies: new Map() }
  for (const [key, entry] of recordEntries(doc.packages)) {
    const id = splitPackageKey(key)
    if (id) {
      addVersion(summary.versions, id.name, id.version)
      if (isRecord(entry) && (entry.requiresBuild === true || entry.gypfile === true)) {
        summary.nativeVersions.add(`${id.name}@${id.version}`)
      }
    }
  }
  for (const [key, entry] of recordEntries(doc.snapshots)) {
    const id = splitPackageKey(key)
    if (!id) {
      continue
    }
    addVersion(summary.versions, id.name, id.version)
    if (isRecord(entry)) {
      const markers = new Set()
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
  }
  return summary
}

function readRootManifest(text) {
  let doc
  try {
    doc = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(doc)) {
    return null
  }
  const specifiers = new Map()
  for (const section of [doc.dependencies, doc.devDependencies, doc.optionalDependencies]) {
    for (const [name, spec] of recordEntries(section)) {
      if (typeof spec === 'string') {
        specifiers.set(name, spec)
      }
    }
  }
  const scripts = new Map()
  for (const [name, body] of recordEntries(doc.scripts)) {
    if (typeof body === 'string') {
      scripts.set(name, body)
    }
  }
  const onlyBuilt = new Set()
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

function sameSet(a, b) {
  return a.size === b.size && [...a].every((item) => b.has(item))
}

/**
 * Mirrors evaluateIsolatedBuildDependencies in src/main/local-modules/isolated-build-dependencies.ts;
 * the script cannot import TypeScript at runtime, so a test holds the two to the same verdicts.
 */
export function evaluateDependencyPolicy({ installed, candidate, approvedAdditions, parseYaml }) {
  const blockers = []
  const requiresBuildApproval = new Set()
  const additions = []
  const installedLock = summarizeLockfile(installed.lockfile, parseYaml)
  const candidateLock = summarizeLockfile(candidate.lockfile, parseYaml)
  const installedManifest = readRootManifest(installed.packageJson)
  const candidateManifest = readRootManifest(candidate.packageJson)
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

  const approved = new Set(approvedAdditions)
  const singletons = new Set(SINGLETON_PACKAGES)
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

  for (const name of [...candidateLock.versions.keys()].sort()) {
    const candidateVersions = candidateLock.versions.get(name) ?? new Set()
    const installedVersions = installedLock.versions.get(name) ?? new Set()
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
      if (!approved.has(name) && !approved.has(label)) {
        blockers.push(`${label} is not approved`)
      }
      const specifier = candidateManifest.specifiers.get(name)
      if (specifier !== undefined && !EXACT_VERSION.test(specifier)) {
        blockers.push(`${name} is not pinned to an exact version (${specifier})`)
      }
      if (TOOLCHAIN_PATTERNS.some((pattern) => pattern.test(name))) {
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

async function readInstalledFile({ verified, baseline, file, exec, readFile }) {
  try {
    return verified.kind === 'git'
      ? await exec('git', ['show', `${verified.commit}:${file}`], { cwd: baseline })
      : readFile(path.join(baseline, file), 'utf8')
  } catch {
    throw new IsolatedBuildRefusal(
      `The baseline has no readable ${file}, so dependency changes cannot be checked. Use a complete checkout of the installed release.`,
      5
    )
  }
}

/**
 * Applies the dependency policy when the overlay replaces the root package.json or lockfile.
 * Returns the approved additions that need an install; throws for anything the policy refuses.
 */
export async function checkDependencyOverlays({
  overlays,
  baseline,
  verified,
  approvedDependencies = [],
  exec,
  readFile = readFileSync,
  parseYaml
}) {
  const changed = new Map(overlays.map(({ id, bytes }) => [id, bytes.toString('utf8')]))
  if (!Object.values(DEPENDENCY_FILES).some((file) => changed.has(file))) {
    return { additions: [] }
  }
  const parse = parseYaml ?? (await import('yaml')).parse
  const installed = {}
  const candidate = {}
  for (const [key, file] of Object.entries(DEPENDENCY_FILES)) {
    installed[key] = await readInstalledFile({ verified, baseline, file, exec, readFile })
    candidate[key] = changed.get(file) ?? installed[key]
  }
  const verdict = evaluateDependencyPolicy({
    installed,
    candidate,
    approvedAdditions: approvedDependencies,
    parseYaml: parse
  })
  if (!verdict.allowed) {
    const reasons = [...verdict.blockers, ...verdict.requiresBuildApproval].slice(0, 5).join('; ')
    throw new IsolatedBuildRefusal(
      `The overlay changes dependencies the isolated build does not allow: ${reasons}. Revert package.json and pnpm-lock.yaml, or pin each addition exactly and approve it by name@version; install scripts, native code and toolchain changes are never allowed.`,
      5
    )
  }
  return { additions: verdict.additions }
}
