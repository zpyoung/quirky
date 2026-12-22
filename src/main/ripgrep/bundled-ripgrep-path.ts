import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-environment'
import {
  BUNDLED_RIPGREP_PACKAGE_BIN_DIR,
  BUNDLED_RIPGREP_RESOURCE_DIR,
  toBundledRipgrepPlatform,
  type BundledRipgrepPlatform
} from '../../shared/bundled-ripgrep'

/** Only unpackaged dev/test hosts may fall back to this; see bundledRipgrepCommand. */
const PATH_RIPGREP_COMMAND = 'rg'

const resolvedPaths = new Map<BundledRipgrepPlatform, string | null>()
const contentKeys = new Map<BundledRipgrepPlatform, string | null>()

function isPackagedApp(): boolean {
  return hasAppEnvironment() && getAppEnvironment().isPackaged()
}

/** `platform` is a `<os>-<arch>` label; an unbundled one still names where rg would live. */
function candidatePaths(platform: string): string[] {
  const candidates: string[] = []
  if (process.resourcesPath) {
    candidates.push(join(process.resourcesPath, BUNDLED_RIPGREP_RESOURCE_DIR, platform, 'rg'))
  }
  // Why nothing else: a packaged app must never run a binary from whatever checkout it was launched in.
  if (isPackagedApp()) {
    // Why: plain-Node quirkyd has no resourcesPath; its build copies rg into its own install root.
    candidates.push(
      join(getAppEnvironment().getAppPath(), BUNDLED_RIPGREP_RESOURCE_DIR, platform, 'rg')
    )
    return candidates
  }
  // Why: development and test hosts run from a checkout where only node_modules holds the binaries.
  const roots = [hasAppEnvironment() ? getAppEnvironment().getAppPath() : null, process.cwd()]
  for (const root of roots) {
    if (root) {
      candidates.push(join(root, BUNDLED_RIPGREP_PACKAGE_BIN_DIR, platform, 'rg'))
    }
  }
  return candidates
}

function realpathOrSelf(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

// Why never throw: the key only gates the SSH upload, which must not break relay deploy.
function hashBinary(binaryPath: string | null): string | null {
  if (!binaryPath) {
    return null
  }
  try {
    return createHash('sha256').update(readFileSync(binaryPath)).digest('hex').slice(0, 16)
  } catch {
    return null
  }
}

/** Absolute path to Quirky's own ripgrep for `platform`, or null when this install lacks it. */
export function resolveBundledRipgrepPath(platform: BundledRipgrepPlatform): string | null {
  if (!resolvedPaths.has(platform)) {
    const found = candidatePaths(platform).find((path) => existsSync(path))
    // Why realpath: dev checkouts reach the package through pnpm symlinks, which SSH uploads reject.
    resolvedPaths.set(platform, found ? realpathOrSelf(found) : null)
  }
  return resolvedPaths.get(platform) ?? null
}

/**
 * The rg command for a local spawn: this host's bundled binary. Falls back to PATH `rg` only in
 * unpackaged dev/test hosts.
 */
export function bundledRipgrepCommand(): string {
  const platform = toBundledRipgrepPlatform(process.platform, process.arch)
  const resolved = platform ? resolveBundledRipgrepPath(platform) : null
  if (resolved) {
    return resolved
  }
  if (!isPackagedApp()) {
    return PATH_RIPGREP_COMMAND
  }
  // Why the expected path, not bare 'rg': a damaged packaged install must fail with ENOENT instead
  // of running whatever a bare name resolves to. This covers an arch we do not bundle too: it has
  // no candidate of its own, but naming where rg would have lived keeps a bare name from spawn.
  return (
    candidatePaths(platform ?? `${process.platform}-${process.arch}`)[0] ?? PATH_RIPGREP_COMMAND
  )
}

/**
 * Short content hash of this install's binary for `platform`. Keys the SSH remote cache so any
 * change to the shipped bytes (a package bump, a rebuild, re-signing) re-uploads without a manual step.
 */
export function bundledRipgrepContentKey(platform: BundledRipgrepPlatform): string | null {
  if (!contentKeys.has(platform)) {
    contentKeys.set(platform, hashBinary(resolveBundledRipgrepPath(platform)))
  }
  return contentKeys.get(platform) ?? null
}

export function resetBundledRipgrepPathCacheForTests(): void {
  resolvedPaths.clear()
  contentKeys.clear()
}

// Why no git/readdir fallback: VS Code ships the same contract — a bundled rg that cannot start
// means a damaged install or security-software block, which a slower partial listing would hide.
export function bundledRipgrepUnavailableError(): Error {
  return new Error(
    "Quirky's bundled search tool (ripgrep) could not start. Reinstall Quirky, or allow it in your security software."
  )
}
