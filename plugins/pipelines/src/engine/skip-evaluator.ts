import type { StageSkipCondition } from '../domain/pipeline-schema'
import { sha256Hex } from '../store/pipelines-db'
import type { StageDecisionKind } from './run-state'

export type SkipFacts = {
  diffLines: number | null
  changedFiles: readonly string[] | null
  hasFolderMember: boolean
  shellExitCode?: number | null
}

function globMatches(glob: string, filePath: string): boolean {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE::')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/::DOUBLE::/g, '.*')
  return new RegExp(`^${escaped}$`).test(filePath.replaceAll('\\', '/').replace(/^(\.\/)+/, ''))
}

export function evaluateSkipCondition(
  condition: StageSkipCondition,
  facts: SkipFacts
): { met: boolean; reason: string } {
  switch (condition.kind) {
    case 'diff-lines-lt':
      if (facts.hasFolderMember || facts.diffLines === null) {
        return { met: false, reason: 'diff line count unavailable' }
      }
      return facts.diffLines < condition.lines
        ? { met: true, reason: `diff under ${condition.lines} lines (${facts.diffLines})` }
        : { met: false, reason: `diff is ${facts.diffLines} lines` }
    case 'changed-files-match':
      if (!facts.changedFiles || facts.changedFiles.length === 0) {
        return { met: false, reason: 'no changed files' }
      }
      return facts.changedFiles.every((f) => globMatches(condition.glob, f))
        ? { met: true, reason: `all changed files match ${condition.glob}` }
        : { met: false, reason: `changed files do not all match ${condition.glob}` }
    case 'workspace-kind':
      return facts.hasFolderMember
        ? { met: true, reason: 'workspace uses folder members' }
        : { met: false, reason: 'workspace uses git members' }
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
