/**
 * Verbatim pre-guard copy of `cross-platform-path.ts`, kept only so
 * `cross-platform-path-guards.test.ts` can differentially fuzz the guarded version
 * against what shipped. Comments were stripped; the code is otherwise unchanged. Update this file
 * only when the guarded original is meant to change behaviour.
 */

const SLASH_CHAR_CODE = '/'.charCodeAt(0)

function collapseRuntimePathSlashes(value: string): string {
  return value.replace(/\/+/g, '/')
}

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
