#!/usr/bin/env node
// Builds a version-matched copy of the installed app with approved local module overlays, under a
// separate identity and profile, so the installed app's live graph is never touched.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { DEV_BUNDLE_ID } from './dev-electron-bundle-identity.mjs'
import {
  getAppDataDir,
  releaseDevPort,
  resolveDevInstancePorts
} from './dev-instance-isolation.mjs'

const execFileAsync = promisify(execFile)

export const LOCAL_BUILD_APP_NAME = 'Quirky Local Build'
export const LOCAL_BUILD_BUNDLE_ID = `${DEV_BUNDLE_ID.replace(/\.dev$/u, '')}.localbuild`
export const RECORD_FILE = 'isolated-build.json'
const OVERLAY_FILE = 'overlay.json'
const PROFILE_MARKER_FILE = 'quirky-local-build-profile.json'
const ERROR_PREFIX = 'ISOLATED_BUILD_ERROR '
const MAX_SOCKET_PATH = 100
const SOCKET_SUFFIX_BYTES = 40
const SAFE_ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'SHELL',
  'USER',
  'LOGNAME',
  'TERM'
]
const USAGE = `Usage: local-modules-isolated-build.mjs --baseline <checkout> --overlay <manifest.json>
  --out <dir> --plan <planId> --installed-commit <sha> [--digest-manifest <file>]
  [--approve-dependency <name[@version]>]... [--launch] [--web] [--cli] [--installed-cli <path>]`
const CLI_OVERLAY_PREFIX = 'src/cli/'
const CLI_BUNDLE = path.join('out', 'cli', 'index.js')
const LOCAL_CLI_PROTOCOL = 1
const LOCAL_CLI_WRAPPER_PREFIX = 'quirky-local-'
const LOCAL_CLI_WRAPPER_MARKER = '# quirky-local-build wrapper'
const DEPENDENCY_APPROVAL = /^(@[a-z0-9._~-]+\/)?[a-z0-9._~-]+(@[0-9A-Za-z.+-]+)?$/u

/** A refusal the caller can act on; exitCode separates baseline, overlay and build failures. */
export class IsolatedBuildRefusal extends Error {
  constructor(message, exitCode = 1) {
    super(message)
    this.exitCode = exitCode
  }
}

export function parseArgs(argv) {
  const options = { launch: false, web: false, cli: false, approvedDependencies: [] }
  const valued = {
    '--baseline': 'baseline',
    '--overlay': 'overlay',
    '--out': 'out',
    '--plan': 'plan',
    '--installed-commit': 'installedCommit',
    '--digest-manifest': 'digestManifest',
    '--installed-cli': 'installedCli'
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--launch') {
      options.launch = true
    } else if (arg === '--web') {
      options.web = true
    } else if (arg === '--cli') {
      options.cli = true
    } else if (arg === '--approve-dependency') {
      const value = argv[++index]
      if (value === undefined || !DEPENDENCY_APPROVAL.test(value)) {
        throw new IsolatedBuildRefusal(
          `--approve-dependency needs a package name or name@version.\n${USAGE}`,
          64
        )
      }
      options.approvedDependencies.push(value)
    } else if (arg in valued) {
      const value = argv[++index]
      if (value === undefined || value.startsWith('--')) {
        throw new IsolatedBuildRefusal(`${arg} needs a value.\n${USAGE}`, 64)
      }
      options[valued[arg]] = value
    } else {
      throw new IsolatedBuildRefusal(`Unknown argument: ${arg}\n${USAGE}`, 64)
    }
  }
  for (const key of ['baseline', 'overlay', 'out', 'plan']) {
    if (!options[key]) {
      throw new IsolatedBuildRefusal(`Missing --${key}.\n${USAGE}`, 64)
    }
  }
  return options
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function isSafeRelativeId(id) {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    !id.includes('?') &&
    !id.includes('\0') &&
    !path.isAbsolute(id) &&
    !id
      .split('/')
      .some((part) => part === '..' || part === '.' || part === '' || part === '.git') &&
    !id.startsWith('node_modules/')
  )
}

/** Overlay manifest entries are `{id, root, digest}`; ids are root-relative and must stay inside it. */
export function parseOverlayManifest(text) {
  let entries
  try {
    entries = JSON.parse(text)
  } catch {
    throw new IsolatedBuildRefusal('The overlay manifest is not valid JSON.', 64)
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new IsolatedBuildRefusal('The overlay manifest lists no files.', 64)
  }
  return entries.map((entry) => {
    if (
      !isSafeRelativeId(entry?.id) ||
      typeof entry.root !== 'string' ||
      !path.isAbsolute(entry.root) ||
      !/^[a-f0-9]{64}$/u.test(entry.digest ?? '')
    ) {
      throw new IsolatedBuildRefusal(
        `The overlay manifest has an invalid entry: ${JSON.stringify(entry?.id)}.`,
        64
      )
    }
    return { id: entry.id, root: entry.root, digest: entry.digest }
  })
}

/**
 * Reads every overlay file and refuses unless its bytes still match the digest the human approved.
 * Symlinks are refused so an approved path cannot be redirected after approval.
 */
export function readApprovedOverlays(
  overlays,
  { readFile = readFileSync, lstat = lstatSync } = {}
) {
  return overlays.map(({ id, root, digest }) => {
    const file = path.join(root, id)
    let bytes
    try {
      if (lstat(file).isSymbolicLink()) {
        throw new Error('is a symbolic link')
      }
      bytes = readFile(file)
    } catch (error) {
      throw new IsolatedBuildRefusal(
        `Cannot read approved overlay ${id}: ${error instanceof Error ? error.message : error}.`,
        3
      )
    }
    if (sha256Hex(bytes) !== digest) {
      throw new IsolatedBuildRefusal(
        `Overlay ${id} changed after it was approved. Save the file again and apply the new plan.`,
        3
      )
    }
    return { id, bytes }
  })
}

function parsePorcelainPaths(output) {
  const fields = output.split('\0').filter(Boolean)
  const paths = []
  for (let index = 0; index < fields.length; index++) {
    const status = fields[index].slice(0, 2)
    paths.push(fields[index].slice(3))
    if (status.includes('R') || status.includes('C')) {
      paths.push(fields[++index])
    }
  }
  return paths
}

const DIRTY_REMEDY =
  'Commit or discard those changes, or choose a baseline checkout that is clean at the installed commit.'

/**
 * Proves the baseline matches the installed build apart from the selected overlay paths. Git
 * checkouts must sit at the installed commit with no modified tracked file outside the selection;
 * other folders need a per-file digest manifest. Never relaxes to "build whatever is there".
 */
export async function verifyBaseline({
  baseline,
  selected,
  installedCommit,
  digestManifest,
  exec,
  readFile = readFileSync
}) {
  const hasGit = existsSync(path.join(baseline, '.git'))
  if (hasGit) {
    if (!/^[0-9a-f]{40}$/u.test(installedCommit ?? '')) {
      throw new IsolatedBuildRefusal(
        'The installed build did not report its release commit, so a Git baseline cannot be matched. Pass --installed-commit.',
        2
      )
    }
    const head = (await exec('git', ['rev-parse', 'HEAD'], { cwd: baseline })).trim()
    if (head !== installedCommit) {
      throw new IsolatedBuildRefusal(
        `Baseline is at ${head.slice(0, 12)} but the installed build is ${installedCommit.slice(0, 12)}. Check out the installed commit in a separate worktree and use it as the baseline.`,
        2
      )
    }
    const status = await exec('git', ['status', '--porcelain=v1', '-z', '--untracked-files=no'], {
      cwd: baseline
    })
    const dirty = parsePorcelainPaths(status).filter((file) => !selected.has(file))
    if (dirty.length > 0) {
      throw new IsolatedBuildRefusal(
        `Baseline has modified files outside the selection: ${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', ...' : ''}. ${DIRTY_REMEDY}`,
        2
      )
    }
    return { kind: 'git', commit: head }
  }
  if (!digestManifest) {
    throw new IsolatedBuildRefusal(
      'The baseline is not a Git checkout and no per-file digest manifest was provided, so it cannot be matched to the installed build. Use a Git checkout at the installed commit, or pass --digest-manifest with the installed sources.',
      2
    )
  }
  const files = readDigestManifest(readFile(digestManifest, 'utf8'))
  for (const [file, digest] of Object.entries(files)) {
    if (selected.has(file)) {
      continue
    }
    let actual
    try {
      actual = sha256Hex(readFile(path.join(baseline, file)))
    } catch {
      throw new IsolatedBuildRefusal(`Baseline is missing ${file}. ${DIRTY_REMEDY}`, 2)
    }
    if (actual !== digest) {
      throw new IsolatedBuildRefusal(
        `Baseline file ${file} differs from the installed build. ${DIRTY_REMEDY}`,
        2
      )
    }
  }
  return { kind: 'digest-manifest', files: Object.keys(files) }
}

function readDigestManifest(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new IsolatedBuildRefusal('The digest manifest is not valid JSON.', 2)
  }
  const files = parsed?.files ?? parsed
  const entries = files && typeof files === 'object' ? Object.entries(files) : []
  if (
    entries.length === 0 ||
    entries.some(([file, digest]) => !isSafeRelativeId(file) || !/^[a-f0-9]{64}$/u.test(digest))
  ) {
    throw new IsolatedBuildRefusal(
      'The digest manifest must map relative paths to sha256 digests.',
      2
    )
  }
  return Object.fromEntries(entries)
}

/** Environment for the build and the launched app: a new identity, profile and ports, no inherited QUIRKY_* state. */
export function localBuildIdentity({ outDir, planId, ports = {}, baseEnv = process.env }) {
  const profileDir = path.join(outDir, 'profile')
  const instanceKey = `localbuild:${planId.slice(0, 12)}`
  const env = {}
  for (const key of SAFE_ENV_KEYS) {
    if (baseEnv[key] !== undefined) {
      env[key] = baseEnv[key]
    }
  }
  Object.assign(env, {
    QUIRKY_USER_DATA_PATH: profileDir,
    QUIRKY_DEV_USER_DATA_PATH: profileDir,
    QUIRKY_DEV_INSTANCE_KEY: instanceKey,
    QUIRKY_DEV_INSTANCE_LABEL: LOCAL_BUILD_APP_NAME,
    QUIRKY_DEV_DOCK_TITLE: LOCAL_BUILD_APP_NAME,
    QUIRKY_DEV_MACOS_BUNDLE_ID: LOCAL_BUILD_BUNDLE_ID,
    QUIRKY_DEV_STABLE_NAME: '1',
    QUIRKY_LOCAL_BUILD_PLAN: planId,
    QUIRKY_LOCAL_BUILD_INSTANCE: localBuildInstance(profileDir),
    pnpm_config_verify_deps_before_run: 'false',
    npm_config_verify_deps_before_run: 'false'
  })
  if (ports.rendererPort) {
    env.QUIRKY_DEV_RENDERER_PORT = String(ports.rendererPort)
  }
  return {
    appName: LOCAL_BUILD_APP_NAME,
    bundleId: LOCAL_BUILD_BUNDLE_ID,
    instanceKey,
    profileDir,
    env,
    extraArgs: ports.cdpPort ? [`--remote-debugging-port=${ports.cdpPort}`] : []
  }
}

/** Refuses output locations that could reach production state or overflow a runtime socket path. */
export function checkOutputDir(outDir, baseline, env = process.env, maxPath = MAX_SOCKET_PATH) {
  const resolved = path.resolve(outDir)
  const appData = getAppDataDir(env)
  const underAppData = path.relative(appData, resolved)
  if (
    !underAppData.startsWith('..') &&
    !path.isAbsolute(underAppData) &&
    /^quirky/iu.test(underAppData.split(path.sep)[0] ?? '')
  ) {
    throw new IsolatedBuildRefusal(
      'The output directory is inside an installed or dev Quirky profile. Choose a directory outside Application Support.',
      64
    )
  }
  const relation = path.relative(path.resolve(baseline), resolved)
  if (!relation.startsWith('..') && !path.isAbsolute(relation)) {
    throw new IsolatedBuildRefusal(
      'The output directory must be outside the baseline checkout.',
      64
    )
  }
  if (Buffer.byteLength(path.join(resolved, 'profile')) + SOCKET_SUFFIX_BYTES > maxPath) {
    throw new IsolatedBuildRefusal(
      'The output directory path is too long for the profile runtime sockets. Choose a shorter --out.',
      64
    )
  }
  return resolved
}

function prepareOutputDir(outDir) {
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  const owned =
    existsSync(path.join(outDir, RECORD_FILE)) ||
    existsSync(path.join(outDir, 'profile', PROFILE_MARKER_FILE))
  // the app writes the overlay manifest into a fresh output directory before it starts the script
  if (!owned && readdirSync(outDir).some((name) => name !== OVERLAY_FILE)) {
    throw new IsolatedBuildRefusal('The output directory is not empty. Choose a new directory.', 64)
  }
  rmSync(path.join(outDir, 'source'), { recursive: true, force: true })
  rmSync(path.join(outDir, RECORD_FILE), { force: true })
  // a previous run's profile may hold state from its own session; each build starts empty
  rmSync(path.join(outDir, 'profile'), { recursive: true, force: true })
  const profileDir = path.join(outDir, 'profile')
  mkdirSync(profileDir, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(profileDir, PROFILE_MARKER_FILE), `${JSON.stringify({ version: 1 })}\n`)
}

async function listBaselineFiles({ baseline, verified, exec }) {
  if (verified.kind === 'digest-manifest') {
    return verified.files
  }
  return (await exec('git', ['ls-files', '-z'], { cwd: baseline })).split('\0').filter(Boolean)
}

function copyBaselineFile(baseline, sourceDir, file) {
  const from = path.join(baseline, file)
  const to = path.join(sourceDir, file)
  mkdirSync(path.dirname(to), { recursive: true })
  const stats = lstatSync(from)
  if (stats.isSymbolicLink()) {
    symlinkSync(readlinkSync(from), to)
  } else if (stats.isFile()) {
    copyFileSync(from, to)
  }
}

/** Copies the baseline minus the selected paths, links its node_modules, then writes the approved overlay bytes. */
export async function materializeSource({
  baseline,
  sourceDir,
  verified,
  overlays,
  exec,
  linkModules = true
}) {
  const selected = new Set(overlays.map(({ id }) => id))
  const files = await listBaselineFiles({ baseline, verified, exec })
  mkdirSync(sourceDir, { recursive: true })
  for (const file of files) {
    if (isSafeRelativeId(file) && !selected.has(file)) {
      copyBaselineFile(baseline, sourceDir, file)
    }
  }
  const packageDirs = new Set([''])
  for (const file of files) {
    if (path.basename(file) === 'package.json') {
      packageDirs.add(path.dirname(file) === '.' ? '' : path.dirname(file))
    }
  }
  for (const dir of linkModules ? packageDirs : []) {
    const modules = path.join(baseline, dir, 'node_modules')
    if (existsSync(modules)) {
      mkdirSync(path.join(sourceDir, dir), { recursive: true })
      symlinkSync(realpathSync(modules), path.join(sourceDir, dir, 'node_modules'))
    }
  }
  for (const { id, bytes } of overlays) {
    const target = path.join(sourceDir, id)
    mkdirSync(path.dirname(target), { recursive: true })
    rmSync(target, { force: true })
    writeFileSync(target, bytes)
  }
}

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

/** The instance id this build's local CLI wrapper is pinned to; stable for one profile directory. */
export function localBuildInstance(profileDir) {
  return `localbuild-${sha256Hex(path.resolve(profileDir)).slice(0, 12)}`
}

/** Mirrors computeLocalCliBuildId in src/cli/local-build/build-id.ts; a test holds the two equal. */
export function computeLocalCliBuildId(overlays, installedVersion) {
  const ordered = overlays
    .map(({ id, digest }) => [id, digest])
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return sha256Hex(JSON.stringify([installedVersion, ordered]))
}

function quotePosixShell(value) {
  return `'${value.replace(/'/gu, "'\\''")}'`
}

function canonicalPath(target) {
  const absolute = path.resolve(target)
  try {
    return realpathSync(absolute)
  } catch {
    const parent = path.dirname(absolute)
    return parent === absolute
      ? absolute
      : path.join(canonicalPath(parent), absolute.slice(parent.length))
  }
}

function isInside(parent, child) {
  const relation = path.relative(parent, child)
  return relation === '' || (!relation.startsWith('..') && !path.isAbsolute(relation))
}

/**
 * Mirrors materializeLocalCliWrapper in src/cli/local-build/wrapper-materializer.ts, which this
 * script cannot import at runtime. Writes `<outDir>/bin/quirky-local-<buildId12>` and its manifest;
 * refuses PATH directories, the installed CLI and files it did not write.
 */
export function materializeLocalCliWrapper({
  outDir,
  manifest,
  bundlePath,
  nodePath,
  installedCliPath,
  pathEnv = process.env.PATH ?? ''
}) {
  if (manifest.buildId !== computeLocalCliBuildId(manifest.overlays, manifest.installedVersion)) {
    throw new IsolatedBuildRefusal(
      'The local CLI build manifest buildId does not match its overlays.'
    )
  }
  const out = canonicalPath(outDir)
  const binDir = path.join(out, 'bin')
  const wrapperPath = path.join(
    binDir,
    `${LOCAL_CLI_WRAPPER_PREFIX}${manifest.buildId.slice(0, 12)}`
  )
  const bundle = canonicalPath(bundlePath)
  if (!isInside(out, bundle)) {
    throw new IsolatedBuildRefusal(
      'The local CLI bundle must be inside the build output directory.'
    )
  }
  if (installedCliPath) {
    const installed = canonicalPath(installedCliPath)
    if (canonicalPath(wrapperPath) === installed || isInside(path.dirname(installed), binDir)) {
      throw new IsolatedBuildRefusal('Refusing to write next to or over the installed Quirky CLI.')
    }
  }
  const pathDirs = pathEnv
    .split(path.delimiter)
    .filter((entry) => path.isAbsolute(entry))
    .map(canonicalPath)
  if (pathDirs.includes(binDir)) {
    throw new IsolatedBuildRefusal('Refusing to write the local CLI into a directory on PATH.')
  }
  const existing = lstatSync(wrapperPath, { throwIfNoEntry: false })
  if (
    existing &&
    (!existing.isFile() || !readFileSync(wrapperPath, 'utf8').includes(LOCAL_CLI_WRAPPER_MARKER))
  ) {
    throw new IsolatedBuildRefusal('Refusing to overwrite a file that is not a local CLI wrapper.')
  }

  mkdirSync(binDir, { recursive: true, mode: 0o755 })
  const manifestPath = path.join(out, `manifest-${manifest.buildId.slice(0, 12)}.json`)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  const script = [
    '#!/bin/sh',
    LOCAL_CLI_WRAPPER_MARKER,
    `exec ${quotePosixShell(nodePath)} ${quotePosixShell(bundle)} --local-build-manifest ${quotePosixShell(manifestPath)} "$@"`,
    ''
  ].join('\n')
  const staged = `${wrapperPath}.tmp-${process.pid}`
  writeFileSync(staged, script, { mode: 0o755 })
  renameSync(staged, wrapperPath)
  return { wrapperPath, manifestPath }
}

/** A plain Node binary for the wrapper; the app's own binary is Electron and would open a window. */
export function resolveWrapperNode(env = process.env, execPath = process.execPath) {
  if (!process.versions.electron) {
    return execPath
  }
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    const candidate = path.join(dir, 'node')
    if (path.isAbsolute(dir) && existsSync(candidate)) {
      return candidate
    }
  }
  throw new IsolatedBuildRefusal(
    'The local CLI wrapper needs a Node binary on PATH, and none was found.',
    4
  )
}

export function wantsLocalCli(options, overlays) {
  return options.cli === true || overlays.some(({ id }) => id.startsWith(CLI_OVERLAY_PREFIX))
}

function readInstalledVersion(baseline, readFile = readFileSync) {
  let version
  try {
    version = JSON.parse(readFile(path.join(baseline, 'package.json'), 'utf8')).version
  } catch {
    version = undefined
  }
  if (typeof version !== 'string' || version.length === 0 || version.length > 128) {
    throw new IsolatedBuildRefusal(
      'The baseline package.json has no version, so the local CLI build cannot be tied to the installed release.',
      2
    )
  }
  return version
}

/**
 * Builds the CLI bundle inside the materialized source and writes the versioned wrapper. Runs the
 * compile and bin check directly because `pnpm run build:cli` also links a global command.
 */
async function buildLocalCli({
  options,
  baseline,
  outDir,
  sourceDir,
  overlays,
  profileDir,
  env,
  report,
  run,
  nodePath
}) {
  const steps = [
    ['config/scripts/build-cli.mjs'],
    ['config/scripts/verify-cli-bin.mjs', '--fix-executable', '--fix-package-json']
  ]
  for (const args of steps) {
    report(`building local CLI: node ${args.join(' ')}`)
    const code = await run(process.execPath, args, { cwd: sourceDir, env: nodeEnv(env), report })
    if (code !== 0) {
      throw new IsolatedBuildRefusal(
        `The local CLI build step "node ${args.join(' ')}" failed with exit code ${code}; nothing was changed in the installed CLI.`,
        4
      )
    }
  }
  const bundlePath = path.join(sourceDir, CLI_BUNDLE)
  if (!existsSync(bundlePath)) {
    throw new IsolatedBuildRefusal(
      `The CLI build finished without producing ${CLI_BUNDLE}; nothing was changed in the installed CLI.`,
      4
    )
  }
  const installedVersion = readInstalledVersion(baseline)
  const manifestOverlays = overlays.map(({ id, digest }) => ({ id, digest }))
  const manifest = {
    buildId: computeLocalCliBuildId(manifestOverlays, installedVersion),
    installedVersion,
    protocols: [LOCAL_CLI_PROTOCOL],
    overlays: manifestOverlays,
    targetInstance: localBuildInstance(profileDir)
  }
  const { wrapperPath, manifestPath } = materializeLocalCliWrapper({
    outDir,
    manifest,
    bundlePath,
    nodePath,
    installedCliPath: options.installedCli,
    pathEnv: env.PATH ?? ''
  })
  return {
    cliPath: wrapperPath,
    cliManifestPath: manifestPath,
    cliInstance: manifest.targetInstance
  }
}

/** The app binary is Electron; it runs scripts as plain Node only with this flag. */
function nodeEnv(env) {
  return process.versions.electron ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env
}

function runStreaming(command, args, { cwd, env, report }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => report(String(chunk).trimEnd()))
    }
    child.once('error', reject)
    child.once('exit', (code) => resolve(code ?? 1))
  })
}

async function installApprovedDependencies({ sourceDir, env, report, run }) {
  report('installing approved dependencies without lifecycle scripts')
  const code = await run('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], {
    cwd: sourceDir,
    env,
    report
  })
  if (code !== 0) {
    throw new IsolatedBuildRefusal(
      `Installing the approved dependencies failed with exit code ${code}. Check that the lockfile matches package.json and that the registry is reachable; nothing was changed in the installed app.`,
      4
    )
  }
}

async function buildSource({ sourceDir, env, report, run, web = false }) {
  const steps = [
    ['pnpm', ['run', 'build:packages']],
    [process.execPath, ['config/scripts/run-electron-vite-build.mjs']],
    ...(web ? [['pnpm', ['run', 'build:web-from-renderer']]] : [])
  ]
  for (const [command, args] of steps) {
    report(`building: ${path.basename(command)} ${args.join(' ')}`)
    const stepEnv = command === process.execPath ? nodeEnv(env) : env
    const code = await run(command, args, { cwd: sourceDir, env: stepEnv, report })
    if (code !== 0) {
      throw new IsolatedBuildRefusal(
        `The build step "${path.basename(command)} ${args.join(' ')}" failed with exit code ${code}. The baseline's toolchain must be installed (pnpm install in the baseline); nothing was changed in the installed app.`,
        4
      )
    }
  }
}

function launchBuiltApp({ sourceDir, env, extraArgs, spawnDetached }) {
  const cli = path.join(sourceDir, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
  // electron-vite drops the flag before it starts the app itself
  return spawnDetached(process.execPath, [cli, 'preview', ...extraArgs], {
    cwd: sourceDir,
    env: nodeEnv(env)
  })
}

function defaultSpawnDetached(command, args, { cwd, env }) {
  const child = spawn(command, args, { cwd, env, stdio: 'ignore', detached: true })
  child.unref()
  return child.pid
}

async function gitExec(file, args, options) {
  const { stdout } = await execFileAsync(file, args, { ...options, maxBuffer: 64 * 1024 * 1024 })
  return stdout
}

export const TRUST_WARNING =
  'WARNING: local module code runs as trusted code with your user permissions. Build untrusted code in a disposable VM, not here.'

/** Runs the whole flow; every dependency is injectable so the flow is testable without Git or Electron. */
export async function runIsolatedBuild(options, deps = {}) {
  const {
    exec = gitExec,
    run = runStreaming,
    report = (line) => console.error(line),
    spawnDetached = defaultSpawnDetached,
    env = process.env,
    now = () => new Date().toISOString(),
    resolvePorts = resolveDevInstancePorts,
    maxProfilePath = MAX_SOCKET_PATH
  } = deps
  report(TRUST_WARNING)
  const baseline = realpathSync(path.resolve(options.baseline))
  const outDir = checkOutputDir(options.out, baseline, env, maxProfilePath)
  const overlays = parseOverlayManifest(readFileSync(options.overlay, 'utf8'))
  const approved = readApprovedOverlays(overlays)
  const selected = new Set(overlays.map(({ id }) => id))
  const verifyInput = {
    baseline,
    selected,
    installedCommit: options.installedCommit,
    digestManifest: options.digestManifest,
    exec
  }
  const verified = await verifyBaseline(verifyInput)
  const { additions } = await checkDependencyOverlays({
    overlays: approved,
    baseline,
    verified,
    approvedDependencies: options.approvedDependencies,
    exec
  })

  prepareOutputDir(outDir)
  const sourceDir = path.join(outDir, 'source')
  report(`materializing ${approved.length} overlay file(s) onto the baseline`)
  await materializeSource({
    baseline,
    sourceDir,
    verified,
    overlays: approved,
    exec,
    linkModules: additions.length === 0
  })
  // the baseline could change while it was copied; the copy is only valid if it still matches
  await verifyBaseline(verifyInput)

  const resolvedPorts = await launchPorts(options, resolvePorts)
  const identity = localBuildIdentity({
    outDir,
    planId: options.plan,
    ports: resolvedPorts,
    baseEnv: env
  })
  const buildEnv = { ...identity.env }
  if (verified.kind === 'git') {
    // the materialized copy has no .git; the build reads its commit from the baseline's
    buildEnv.GIT_DIR = (
      await exec('git', ['rev-parse', '--absolute-git-dir'], { cwd: baseline })
    ).trim()
  }
  let launched = false
  try {
    if (additions.length > 0) {
      await installApprovedDependencies({ sourceDir, env: buildEnv, report, run })
    }
    await buildSource({ sourceDir, env: buildEnv, report, run, web: options.web })
    const webBundle = options.web ? path.join(sourceDir, 'out', 'web') : undefined
    if (webBundle && !existsSync(path.join(webBundle, 'index.html'))) {
      throw new IsolatedBuildRefusal(
        'The web projection finished without producing out/web/index.html; nothing was changed in the installed app.',
        4
      )
    }
    let cli
    if (wantsLocalCli(options, overlays)) {
      cli = await buildLocalCli({
        options,
        baseline,
        outDir,
        sourceDir,
        overlays,
        profileDir: identity.profileDir,
        env: buildEnv,
        report,
        run,
        nodePath: resolveWrapperNode(env)
      })
      report(`local CLI: ${cli.cliPath}`)
    }
    const startedAt = now()
    let pid
    if (options.launch) {
      pid = launchBuiltApp({
        sourceDir,
        env: identity.env,
        extraArgs: identity.extraArgs,
        spawnDetached
      })
      launched = true
      report(
        `launched ${identity.appName} (pid ${pid ?? 'unknown'}) with profile ${identity.profileDir}`
      )
    }
    const record = {
      planId: options.plan,
      baselineCommit: verified.kind === 'git' ? verified.commit : null,
      overlays: approved.map(({ id }) => id),
      appPath: path.join(sourceDir, 'out'),
      profileDir: identity.profileDir,
      bundleId: identity.bundleId,
      startedAt,
      ...(webBundle ? { webBundle } : {}),
      ...(cli ?? {}),
      ...(pid ? { pid } : {})
    }
    writeFileSync(path.join(outDir, RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`)
    return record
  } finally {
    // a launched app keeps its port reservation for as long as it runs
    if (!launched && resolvedPorts.rendererPort) {
      releaseDevPort(resolvedPorts.rendererPort)
    }
  }
}

async function launchPorts(options, resolvePorts) {
  if (!options.launch) {
    return {}
  }
  return resolvePorts({ forwardedArgs: [], instanceKey: `localbuild:${options.plan}`, env: {} })
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
    const record = await runIsolatedBuild(options)
    console.log(JSON.stringify(record))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`${ERROR_PREFIX}${message.replace(/\s*\n\s*/gu, ' ')}`)
    process.exitCode = error instanceof IsolatedBuildRefusal ? error.exitCode : 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
