import type { StageSkipCondition } from '../domain/pipeline-schema'
import { sha256Hex } from '../store/pipelines-db'
import type { StageDecisionKind } from './run-state'

export type SkipFacts = {
  diffLines: number | null
  changedFiles: readonly string[] | null
  /** Any folder member; kept because existing callers already supply it. */
  hasFolderMember: boolean
  /**
   * Folder members and no Git members. Absent means "same as any folder", preserving the
   * legacy static-facts callers; the host collector always supplies it explicitly.
   */
  hasFolderOnly?: boolean
  shellExitCode?: number | null
}

function normalizeRepoPath(value: string): string {
  return value.replaceAll('\\', '/').replace(/^(\.\/)+/, '')
}

// An uncompilable class (e.g. an out-of-order range) falls back to a literal `[` so matching never throws.
function toCharacterClass(body: string): string | null {
  const negated = body.startsWith('!') || body.startsWith('^')
  const source = `[${negated ? '^' : ''}${(negated ? body.slice(1) : body).replace(/[\\\]]/g, '\\$&')}]`
  try {
    new RegExp(source)
  } catch {
    return null
  }
  return source
}

/** Native `globToRegExp`: a double star followed by a slash spans zero or more directories, and a trailing slash means everything beneath it. */
function globToRegExp(glob: string): RegExp {
  const pattern = normalizeRepoPath(glob)
  const expanded = pattern.endsWith('/') ? `${pattern}**` : pattern
  let source = ''
  let braceDepth = 0
  for (let i = 0; i < expanded.length; i++) {
    const char = expanded.charAt(i)
    if (char === '*') {
      if (expanded[i + 1] === '*') {
        const followedBySlash = expanded[i + 2] === '/'
        source += followedBySlash ? '(?:.*/)?' : '.*'
        i += followedBySlash ? 2 : 1
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else if (char === '[') {
      const close = expanded.indexOf(']', i + 2)
      const characterClass = close === -1 ? null : toCharacterClass(expanded.slice(i + 1, close))
      if (characterClass === null) {
        source += '\\['
      } else {
        source += characterClass
        i = close
      }
    } else if (char === '{') {
      braceDepth++
      source += '(?:'
    } else if (char === '}' && braceDepth > 0) {
      braceDepth--
      source += ')'
    } else if (char === ',' && braceDepth > 0) {
      source += '|'
    } else {
      source += char.replace(/[.+^$()|\\/]/g, '\\$&')
    }
  }
  source += ')'.repeat(braceDepth)
  return new RegExp(`^${source}$`)
}

export function evaluateSkipCondition(
  condition: StageSkipCondition,
  facts: SkipFacts
): { met: boolean; reason: string } {
  const hasFolderOnly = facts.hasFolderOnly ?? facts.hasFolderMember
  switch (condition.kind) {
    case 'diff-lines-lt':
      if (hasFolderOnly || facts.diffLines === null) {
        return { met: false, reason: 'diff line count unavailable' }
      }
      return facts.diffLines < condition.lines
        ? { met: true, reason: `diff under ${condition.lines} lines (${facts.diffLines})` }
        : {
            met: false,
            reason: `diff is ${facts.diffLines} lines (threshold \u003c ${condition.lines})`
          }
    case 'changed-files-match':
      if (!facts.changedFiles || facts.changedFiles.length === 0) {
        return { met: false, reason: 'no changed files to match' }
      }
      const matcher = globToRegExp(condition.glob)
      return facts.changedFiles.every((f) => matcher.test(normalizeRepoPath(f)))
        ? { met: true, reason: `changed files match ${condition.glob}` }
        : { met: false, reason: `not all changed files match ${condition.glob}` }
    case 'workspace-kind':
      return facts.hasFolderMember
        ? { met: true, reason: 'workspace uses folder members' }
        : { met: false, reason: 'workspace has only git members' }
    case 'shell':
      return facts.shellExitCode === 0
        ? { met: true, reason: 'skip shell command exited 0' }
        : { met: false, reason: `skip shell command exited ${facts.shellExitCode ?? 'unknown'}` }
  }
}

/** Deterministic signature of sorted finding keys for consecutive-round no-progress detection. */
export function findingsSignature(findingKeys: readonly string[]): string {
  const normalized = [...new Set(findingKeys.map((k) => k.trim()).filter(Boolean))].sort()
  return sha256Hex(JSON.stringify(normalized))
}

/** The answers that let a stage go on without its own proof. */
export const PASSING_OPTIONS = ['approve', 'accept', 'skip']

export function decisionOptionsFor(kind: StageDecisionKind): { id: string; label: string }[] {
  switch (kind) {
    case 'stage-approval':
      return [
        { id: 'approve', label: 'Approve' },
        { id: 'send-back', label: 'Send back' }
      ]
    case 'handoff-approval':
      return [
        { id: 'approve', label: 'Approve handoff' },
        { id: 'send-back', label: 'Send back' }
      ]
    case 'round-cap':
      return [
        { id: 'more-rounds', label: 'Allow 1 more round' },
        { id: 'accept', label: 'Accept as-is' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'attempts-exhausted':
      return [
        { id: 'keep-trying', label: 'Keep trying' },
        { id: 'skip', label: 'Skip stage' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'check-errors':
      return [
        { id: 'retry', label: 'Retry check' },
        { id: 'skip', label: 'Skip stage' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'relaunches-exhausted':
      return [
        { id: 'allow-more', label: 'Allow more relaunches' },
        { id: 'skip', label: 'Skip stage' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'stage-skip':
      return [
        { id: 'skip', label: 'Skip stage' },
        { id: 'keep', label: 'Keep stage' }
      ]
    case 'cast-fallback':
      return [
        { id: 'relax', label: 'Relax cast rule' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'missing-skill':
      return [
        { id: 'retry', label: 'Retry with skill' },
        { id: 'prompt-only', label: 'Run prompt-only' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'stuck-hard-limit':
      return [
        { id: 'continue', label: 'Continue session' },
        { id: 'relaunch', label: 'Relaunch fresh' },
        { id: 'skip', label: 'Skip stage' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'unanswered-question':
      return [{ id: 'continue', label: 'Resume' }]
    case 'handoff-paused':
      return [
        { id: 'try-again', label: 'Try again' },
        { id: 'skip', label: 'Skip stage' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'rechecks-exhausted':
      return [
        { id: 'approve', label: 'Accept without it' },
        { id: 'retry', label: 'Allow 1 more recheck' },
        { id: 'send-back', label: 'Send back' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
    case 'progress-stalled':
      return [
        { id: 'go-on', label: 'Let it go on' },
        { id: 'skip', label: 'Skip stage' },
        { id: 'stop', label: 'Stop pipeline' }
      ]
  }
}
