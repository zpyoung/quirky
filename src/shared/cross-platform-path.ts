const SLASH_CHAR_CODE = '/'.charCodeAt(0)

/** macOS spells one folder `/tmp/x` and `/private/tmp/x`; comparison keys use the short form. */
export function foldDarwinPrivateTmp(
  normalizedPosixPath: string,
  platform: NodeJS.Platform
): string {
  if (platform !== 'darwin') {
    return normalizedPosixPath
  }
  if (normalizedPosixPath === '/private/tmp') {
    return '/tmp'
  }
  return normalizedPosixPath.startsWith('/private/tmp/')
    ? normalizedPosixPath.slice('/private'.length)
    : normalizedPosixPath
}

/**
 * Why the probe: `/\/+/g` can only change a string that contains `//`, and the scan is the
 * dominant cost of every comparison key on the FS-event storm path (`includes` is ~30x cheaper).
 */
export function collapseRuntimePathSlashes(value: string): string {
  return value.includes('//') ? value.replace(/\/+/g, '/') : value
}

/**
 * Comparison key only — never return this as, or splice it into, a real path.
 *
 * Why NFC: macOS file pickers and on-disk names yield NFD, while agents such as
 * Claude Code record cwd and encode their project directory names in NFC. Both
 * spell the same file, so a non-ASCII workspace otherwise never matches its own
 * sessions (#10832). Folding here knowingly treats canonically equivalent names
 * as one, which is exact on APFS but permissive on byte-exact Linux/SSH hosts —
 * an acceptable trade, since only comparison keys are affected.
 */
export function normalizeRuntimePathForComparison(value: string): string {
  return trimRuntimePathTrailingSlash(collapseRuntimePathSlashes(value.normalize('NFC')))
}

export function isRuntimePathAbsolute(value: string): boolean {
  return value.startsWith('/')
}

export function resolveRuntimePath(basePath: string, targetPath: string): string {
  if (isRuntimePathAbsolute(targetPath)) {
    return normalizeRuntimePathDots(targetPath)
  }
  return normalizeRuntimePathDots(`${trimRuntimePathTrailingSlash(basePath)}/${targetPath}`)
}

export function getRuntimePathBasename(value: string): string {
  const trimmed = value.replace(/\/+$/g, '')
  return trimmed.slice(trimmed.lastIndexOf('/') + 1)
}

/**
 * Pre-normalizes the root so a fan-out normalizes it once, not once per candidate.
 *
 * Why the name says "normalized": candidates must already be run through
 * `normalizeRuntimePathForComparison`, so an NFD or unslashed spelling handed in
 * raw would silently fail to match.
 */
export function createNormalizedPathInsideOrEqualMatcher(
  rootPath: string
): (normalizedCandidate: string) => boolean {
  const root = normalizeRuntimePathForComparison(rootPath)
  const rootWithBoundary = root === '/' ? root : `${root}/`
  return (normalizedCandidate) =>
    normalizedCandidate === root || normalizedCandidate.startsWith(rootWithBoundary)
}

export function isPathInsideOrEqual(rootPath: string, candidatePath: string): boolean {
  return createNormalizedPathInsideOrEqualMatcher(rootPath)(
    normalizeRuntimePathForComparison(candidatePath)
  )
}

export function relativePathInsideRoot(rootPath: string, candidatePath: string): string | null {
  // Why collapse without NFC: the returned suffix is sliced from this, so it stays byte-exact.
  const normalizedCandidate = trimRuntimePathTrailingSlash(
    collapseRuntimePathSlashes(candidatePath)
  )
  const comparisonRoot = normalizeRuntimePathForComparison(rootPath)
  const comparisonCandidate = normalizeRuntimePathForComparison(candidatePath)

  if (comparisonCandidate === comparisonRoot) {
    return ''
  }
  const comparisonPrefix = comparisonRoot === '/' ? comparisonRoot : `${comparisonRoot}/`
  if (!comparisonCandidate.startsWith(comparisonPrefix)) {
    return null
  }
  return sliceCandidatePastRootSegments(comparisonRoot, normalizedCandidate)
}

/**
 * Why: skip whole root segments rather than a character count. Comparison
 * folding (NFC) changes length, so a folded-prefix length would
 * cut the raw candidate mid-character and fabricate a path; segment positions
 * survive every fold and keep the suffix byte-exact. Scanning rather than
 * splitting keeps watcher event storms allocation-free.
 */
function sliceCandidatePastRootSegments(root: string, candidate: string): string {
  let remainingRootSegments = 0
  let inRootSegment = false
  for (let index = 0; index < root.length; index++) {
    if (root.charCodeAt(index) === SLASH_CHAR_CODE) {
      inRootSegment = false
    } else if (!inRootSegment) {
      inRootSegment = true
      remainingRootSegments++
    }
  }

  let inSegment = false
  for (let index = 0; index < candidate.length; index++) {
    if (candidate.charCodeAt(index) === SLASH_CHAR_CODE) {
      inSegment = false
      continue
    }
    if (!inSegment) {
      inSegment = true
      if (remainingRootSegments-- === 0) {
        return candidate.slice(index)
      }
    }
  }
  return ''
}

function trimRuntimePathTrailingSlash(value: string): string {
  if (!value.endsWith('/') || value === '/') {
    return value
  }
  return value.replace(/\/+$/, '')
}

function normalizeRuntimePathDots(value: string): string {
  const root = value.startsWith('/') ? '/' : ''
  const segments: string[] = []
  for (const segment of value.slice(root.length).split('/')) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (segments.length > 0 && segments.at(-1) !== '..') {
        segments.pop()
      } else if (!root) {
        segments.push(segment)
      }
      continue
    }
    segments.push(segment)
  }
  const suffix = segments.join('/')
  return root ? `${root}${suffix}` : suffix || '.'
}
