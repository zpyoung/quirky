import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { StageGate } from '../domain/pipeline-schema'
import type {
  GateCheckOutcome,
  MemberGateCheckResult,
  StageRunState,
  StageVerdict
} from '../engine/run-state'
import { redactDiagnostic } from '../history/usage-cost-rollup'
import { sha256Hex } from '../store/pipelines-db'

/** One member's gate check result for the current attempt and round, with its output redacted. */
export function makeResult(
  member: ScopeMember,
  check: string,
  command: string | null,
  outcome: GateCheckOutcome,
  reason: string,
  diagnostic: string,
  inputFingerprint: string | null,
  stageState: StageRunState,
  at: string
): MemberGateCheckResult {
  return {
    memberKey: member.memberKey,
    hostId: member.hostId,
    check,
    command,
    outcome,
    reason,
    diagnostic: redactDiagnostic(diagnostic),
    inputFingerprint,
    attempt: stageState.attempts + 1,
    round: stageState.round,
    at
  }
}

/** The verdict a reviewer gate reads for this member: the latest one in the current round. */
export function currentReviewVerdict(
  stageState: StageRunState,
  memberKey: string
): StageVerdict | undefined {
  return stageState.verdicts.findLast(
    (verdict) => verdict.round === stageState.round && verdict.memberKey === memberKey
  )
}

/** A reviewer who authored or modified workspace files can't approve them. */
export function isAuthorVerdict(
  stageState: StageRunState,
  authorSessionIds: readonly string[],
  verdict: StageVerdict
): boolean {
  return (
    authorSessionIds.includes(verdict.bySessionId) ||
    stageState.sessions.some(
      (session) => session.sessionId === verdict.bySessionId && session.taintedAsAuthor
    )
  )
}

/** Covers the author state too, which can change after the verdict was read. */
export function reviewVerdictDigest(
  stageState: StageRunState,
  authorSessionIds: readonly string[],
  memberKey: string
): string {
  const verdict = currentReviewVerdict(stageState, memberKey)
  const byAuthor = !!verdict && isAuthorVerdict(stageState, authorSessionIds, verdict)
  return sha256Hex(JSON.stringify([verdict ?? null, byAuthor]))
}

/** The command an evidence gate runs: the stage's declared or locked test, else its own. */
export function evidenceGateCommand(
  gate: Extract<StageGate, { kind: 'evidence' }>,
  stageState: StageRunState
): string {
  if (gate.check === 'test-fails-now') {
    return stageState.declaredTest?.command ?? ''
  }
  if (gate.check === 'fails-at-base-passes-now') {
    return stageState.lockedTest?.command ?? ''
  }
  return gate.command ?? ''
}

const SHELL_COMMAND_NOT_FOUND =
  /^[\w./-]+:(?: line \d+:)? (?:[^\n:]+: command not found|command not found: \S+)\s*$/m

/**
 * True when a check's command never got to run its tests: the shell found no such program, or pnpm
 * found no package.json. Output is the agent's own work, so this only ever asks the owner; it never passes.
 */
export function checkCouldNotRun(exitCode: number, output: string): boolean {
  return (
    exitCode === 127 ||
    output.includes('ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND') ||
    SHELL_COMMAND_NOT_FOUND.test(output)
  )
}

function firstLine(text: string, max: number): string {
  const line =
    text
      .split('\n')
      .map((part) => part.trim())
      .find((part) => part.length > 0) ?? ''
  const clipped = line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
  return /[.!?…]$/.test(clipped) ? clipped : `${clipped}.`
}

/** Card text naming, per workspace, why the check could not run, so the owner knows no test was seen. */
export function checkCouldNotRunReason(
  command: string,
  members: readonly ScopeMember[],
  results: readonly MemberGateCheckResult[]
): string {
  const perMember = results
    .filter((result) => result.outcome === 'unavailable')
    .map((result) => {
      const label =
        members.find((member) => member.memberKey === result.memberKey)?.label ?? result.memberKey
      return `${label}: ${firstLine(result.diagnostic, 200)}`
    })
  return [
    `Quirky could not run ${command ? `"${command}"` : 'the check'} in these projects, so it did not see their tests pass.`,
    ...perMember
  ].join(' ')
}
