const { createHash } = require('node:crypto')
const { readFileSync, realpathSync } = require('node:fs')
const path = require('node:path')
const { VARIANT_ENV, isLocalDevVariant } = require('./development-variant.cjs')

const MANIFEST_ENV = 'QUIRKY_MOBILE_LOCAL_MODULES_MANIFEST'

const JS_TS_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'])
const NATIVE_EXTENSIONS = new Set([
  '.swift',
  '.kt',
  '.m',
  '.mm',
  '.java',
  '.h',
  '.c',
  '.cpp',
  '.podspec',
  '.gradle',
  '.pbxproj',
  '.plist'
])
const NATIVE_DIRECTORIES = new Set(['ios', 'android'])

/**
 * Decides whether a repo-relative id may be redirected by Metro. Native sources are rejected with
 * `requiresNativeRebuild` because only a new development binary can pick them up.
 */
function classifyOverrideId(id) {
  if (typeof id !== 'string' || id.length === 0) {
    return { ok: false, reason: 'id must be a non-empty string', requiresNativeRebuild: false }
  }
  if (id.includes('\0') || id.includes('\\')) {
    return { ok: false, reason: 'id contains forbidden characters', requiresNativeRebuild: false }
  }
  if (id.startsWith('/') || /^[A-Za-z]:/.test(id)) {
    return {
      ok: false,
      reason: 'id must be repo-relative, not absolute',
      requiresNativeRebuild: false
    }
  }
  const segments = id.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return {
      ok: false,
      reason: 'id must be normalized without traversal',
      requiresNativeRebuild: false
    }
  }
  if (segments[0] !== 'mobile') {
    return { ok: false, reason: 'id must be under mobile/', requiresNativeRebuild: false }
  }
  if (segments.includes('node_modules')) {
    return { ok: false, reason: 'node_modules cannot be overridden', requiresNativeRebuild: false }
  }
  const extension = path.posix.extname(id).toLowerCase()
  if (
    segments.some((segment) => NATIVE_DIRECTORIES.has(segment)) ||
    NATIVE_EXTENSIONS.has(extension)
  ) {
    return {
      ok: false,
      reason: 'native sources need a development binary rebuild',
      requiresNativeRebuild: true
    }
  }
  if (!JS_TS_EXTENSIONS.has(extension)) {
    return {
      ok: false,
      reason: 'only JS/TS sources can be overridden',
      requiresNativeRebuild: false
    }
  }
  const area = segments[1]
  const inModuleSource = area === 'modules' && segments.length > 4 && segments[3] === 'src'
  if (area !== 'app' && area !== 'src' && !inModuleSource) {
    return {
      ok: false,
      reason: 'id must be under mobile/app, mobile/src or mobile/modules/*/src',
      requiresNativeRebuild: false
    }
  }
  return { ok: true }
}

/**
 * Parses manifest JSON text into approved overrides plus rejected entries. Structural problems
 * throw; per-entry problems are returned in `rejected` so callers can report them.
 */
function parseSelectionManifest(text) {
  let raw
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new Error(`Local modules manifest is not valid JSON: ${error.message}`)
  }
  const entries = Array.isArray(raw) ? raw : raw?.overrides
  if (!Array.isArray(entries)) {
    throw new Error('Local modules manifest must be an array or { overrides: [] }')
  }
  const overrides = new Map()
  const rejected = []
  for (const entry of entries) {
    const id = entry?.id
    const verdict = classifyOverrideId(id)
    if (!verdict.ok) {
      rejected.push({
        id: typeof id === 'string' ? id : String(id),
        reason: verdict.reason,
        requiresNativeRebuild: verdict.requiresNativeRebuild
      })
      continue
    }
    if (typeof entry.root !== 'string' || !path.isAbsolute(entry.root)) {
      rejected.push({ id, reason: 'root must be an absolute path', requiresNativeRebuild: false })
      continue
    }
    if (typeof entry.digest !== 'string' || !/^[0-9a-f]{64}$/i.test(entry.digest)) {
      rejected.push({
        id,
        reason: 'digest must be a sha256 hex string',
        requiresNativeRebuild: false
      })
      continue
    }
    if (overrides.has(id)) {
      rejected.push({ id, reason: 'duplicate id', requiresNativeRebuild: false })
      continue
    }
    overrides.set(id, { id, root: path.normalize(entry.root), digest: entry.digest.toLowerCase() })
  }
  return { overrides, rejected }
}

function loadSelectionManifest(manifestPath) {
  return parseSelectionManifest(readFileSync(manifestPath, 'utf8'))
}

/** Throws when any manifest entry was rejected, so a bad selection never falls back silently. */
function assertNoRejectedOverrides(manifest) {
  if (manifest.rejected.length === 0) {
    return
  }
  const lines = manifest.rejected.map(
    (entry) =>
      `  ${entry.id}: ${entry.reason}${entry.requiresNativeRebuild ? ' (native rebuild required)' : ''}`
  )
  throw new Error(`Local modules manifest has rejected overrides:\n${lines.join('\n')}`)
}

/**
 * Returns the manifest path Metro may apply, or undefined when no selection is requested. A
 * manifest without the local-dev variant throws, so a production-identity bundle can never
 * contain local code and the mistake is never silently ignored.
 */
function requireLocalDevForManifest(env = process.env) {
  const manifestPath = env[MANIFEST_ENV]
  if (!manifestPath) {
    return undefined
  }
  if (!isLocalDevVariant(env)) {
    throw new Error(
      `${MANIFEST_ENV} is set but ${VARIANT_ENV} is not local-dev. Local module overrides only apply to the local-dev variant; unset ${MANIFEST_ENV} for a production bundle or set ${VARIANT_ENV}=local-dev.`
    )
  }
  return manifestPath
}

/**
 * Resolves the override file for an approved id and verifies its sha256 against the manifest.
 * Throws naming the file on a missing file, an escape from its root, or a digest mismatch.
 */
function readVerifiedOverridePath(override) {
  const candidate = path.join(override.root, ...override.id.split('/'))
  let real
  try {
    real = realpathSync(candidate)
    const realRoot = realpathSync(override.root)
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
      throw new Error('resolves outside its root')
    }
  } catch (error) {
    throw new Error(`Local module override ${candidate} is unusable: ${error.message}`)
  }
  const actual = createHash('sha256').update(readFileSync(real)).digest('hex')
  if (actual !== override.digest) {
    throw new Error(
      `Local module override ${candidate} does not match its approved digest (expected ${override.digest}, found ${actual})`
    )
  }
  return real
}

/**
 * Builds a Metro `resolveRequest` wrapper that redirects only approved ids. Resolution always runs
 * first so unselected modules and node_modules keep the mobile project's own files.
 */
function createOverrideResolveRequest({ manifest, repoRoot, fallback }) {
  const verified = new Map()
  return (context, moduleName, platform) => {
    const resolution = fallback(context, moduleName, platform)
    if (resolution?.type !== 'sourceFile') {
      return resolution
    }
    const relative = path.relative(repoRoot, resolution.filePath)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      return resolution
    }
    const override = manifest.overrides.get(relative.split(path.sep).join('/'))
    if (!override) {
      return resolution
    }
    if (!verified.has(override.id)) {
      verified.set(override.id, readVerifiedOverridePath(override))
    }
    return { type: 'sourceFile', filePath: verified.get(override.id) }
  }
}

module.exports = {
  MANIFEST_ENV,
  classifyOverrideId,
  parseSelectionManifest,
  loadSelectionManifest,
  assertNoRejectedOverrides,
  requireLocalDevForManifest,
  readVerifiedOverridePath,
  createOverrideResolveRequest
}
