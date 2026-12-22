import { posix as pathPosix } from 'node:path'
import { skillFileMaxDepth } from '../../../shared/skill-discovery-depth'
import type {
  SkillDeleteBlockReason,
  SkillDeletePlacement
} from '../../../shared/skill-delete-contract'
import {
  skillPathDepthBelow,
  skillPathsEqual,
  type SkillPathSemantics
} from '../../../shared/skill-path-containment'
import type { SkillScanRoot } from '../skill-discovery-sources'
import type { SkillPlacementCandidate } from './enumeration'

/**
 * Headroom against ordinary clock and read skew: the displayed value and the
 * host's re-read come from the same `stat` on the same host.
 */
export const SKILL_DELETE_FRESHNESS_TOLERANCE_MS = 1_000

export type SkillDeleteGuardContext = {
  semantics: SkillPathSemantics
  roots: readonly SkillScanRoot[]
}

/**
 * A request carrying no `updatedAt` fails closed: "unknown" is not "unchanged"
 * for a delete.
 */
export function isSkillDeleteFresh(
  displayedUpdatedAt: number | null,
  observedMtimeMs: number | null
): boolean {
  if (displayedUpdatedAt === null || observedMtimeMs === null) {
    return false
  }
  return Math.abs(displayedUpdatedAt - observedMtimeMs) <= SKILL_DELETE_FRESHNESS_TOLERANCE_MS
}

/** The root a path belongs to, honouring depth; null when no root owns it. */
export function owningSkillRoot(
  path: string,
  context: SkillDeleteGuardContext
): SkillScanRoot | null {
  const skillFilePath = pathPosix.join(path, 'SKILL.md')
  for (const root of context.roots) {
    const depth = skillPathDepthBelow(root.path, skillFilePath, context.semantics)
    if (depth !== null && depth <= skillFileMaxDepth(root.sourceKind)) {
      return root
    }
  }
  return null
}

/**
 * Host-side eligibility, re-derived from where the skill actually lives rather
 * than read off the row: `sourceKind` is first-scanned-root-wins, so a
 * plugin-cache or `.system/` skill symlinked into a plain home root reports
 * `home` on the client. The host verdict may be stricter than the badge.
 *
 * A canonical directory *outside* every root is deliberately not blocked here.
 * The rule is "remove every placement Quirky owns, and never touch anything
 * outside its roots" — so a tool-managed skill linked into a repo stays
 * deletable by its links, while its content is left alone. When no placement
 * sits inside a root either, the plan reports `unowned` on that basis instead.
 */
export function blockedCanonicalReason(
  canonicalDirectoryPath: string,
  context: SkillDeleteGuardContext
): SkillDeleteBlockReason | null {
  const canonicalSkillFile = pathPosix.join(canonicalDirectoryPath, 'SKILL.md')
  for (const root of context.roots) {
    const depth = skillPathDepthBelow(root.path, canonicalSkillFile, context.semantics)
    if (depth === null || depth > skillFileMaxDepth(root.sourceKind)) {
      continue
    }
    if (root.sourceKind === 'plugin') {
      return 'plugin'
    }
    if (
      root.sourceKind === 'home' &&
      pathPosix.relative(root.path, canonicalSkillFile).split(context.semantics.sep)[0] ===
        '.system'
    ) {
      return 'bundled'
    }
  }
  return null
}

export type ClassifiedPlacement = SkillDeletePlacement & { root: SkillScanRoot }

/**
 * Each kind compares against a different realpath. Comparing every entry's own
 * realpath against the file identity alone finds every `canonical` placement
 * and silently zero `alias-dir` ones — the exact shape this exists to remove.
 */
export function classifySkillPlacement(
  candidate: SkillPlacementCandidate,
  canonicalSkillFilePath: string,
  context: SkillDeleteGuardContext
): ClassifiedPlacement | null {
  const canonicalDirectoryPath = pathPosix.dirname(canonicalSkillFilePath)
  const owningRoot = owningSkillRoot(candidate.path, context)
  if (!owningRoot || skillPathsEqual(owningRoot.path, candidate.path, context.semantics)) {
    return null
  }
  const placement = (kind: SkillDeletePlacement['kind']): ClassifiedPlacement => ({
    path: candidate.path,
    kind,
    rootLabel: owningRoot.label,
    root: owningRoot
  })

  if (candidate.entryKind === 'symlink') {
    // A symlinked directory's realpath can never equal a file path, so this
    // compares against the canonical *directory*.
    return candidate.directoryRealpath &&
      skillPathsEqual(candidate.directoryRealpath, canonicalDirectoryPath, context.semantics)
      ? placement('alias-dir')
      : null
  }
  if (
    !candidate.skillFileRealpath ||
    !skillPathsEqual(candidate.skillFileRealpath, canonicalSkillFilePath, context.semantics)
  ) {
    return null
  }
  return placement(candidate.skillFileKind === 'symlink' ? 'alias-file' : 'canonical')
}
