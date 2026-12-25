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

export const FOLDER_CHECK_UNAVAILABLE =
  'Isolated Git snapshot checks are unavailable on folder workspaces.'

/** A check command and the folder inside the workspace it runs in; null is the workspace root. */
export type GateCommand = { command: string; cwd: string | null }

/** One member's gate check result for the current attempt and round, with its output redacted. */
export function makeResult(
  member: ScopeMember,
  check: string,
  command: GateCommand | null,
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
    command: command?.command ?? null,
    ...(command?.cwd ? { cwd: command.cwd } : {}),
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

/** Recorded on a verdict whose agent gave the handoff of an author of this stage. */
export const AUTHOR_REPORTED = 'handoff_id_of_an_author'

/** A reviewer who authored or modified workspace files, or says it did, can't approve them. */
export function isAuthorVerdict(
  stageState: StageRunState,
  authorSessionIds: readonly string[],
  verdict: Pick<StageVerdict, 'bySessionId' | 'reporter'>
): boolean {
  const { reporter } = verdict
  if (reporter && 'unresolved' in reporter && reporter.unresolved === AUTHOR_REPORTED) {
    return true
  }
  const reviewers = [
    verdict.bySessionId,
    ...(reporter && 'sessionId' in reporter ? [reporter.sessionId] : [])
  ]
  return (
    reviewers.some((sessionId) => authorSessionIds.includes(sessionId)) ||
    stageState.sessions.some(
      (session) => session.taintedAsAuthor && reviewers.includes(session.sessionId)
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

type EvidenceGate = Extract<StageGate, { kind: 'evidence' }>

/** True when the definition leaves the test command to each member's own manifests or override. */
export function usesMemberTestCommands(gate: StageGate): boolean {
  return gate.kind === 'evidence' && gate.check === 'tests-pass' && !gate.command?.trim()
}

/** The command an evidence gate runs: the stage's declared or locked test, its own, or the member's. */
export function evidenceGateCommand(
  gate: EvidenceGate,
  stageState: StageRunState,
  memberKey: string
): GateCommand {
  if (gate.check === 'test-fails-now') {
    return { command: stageState.declaredTest?.command ?? '', cwd: null }
  }
  if (gate.check === 'fails-at-base-passes-now') {
    return { command: stageState.lockedTest?.command ?? '', cwd: null }
  }
  if (usesMemberTestCommands(gate)) {
    const chosen = stageState.testCommands?.[memberKey]
    return chosen?.status === 'resolved'
      ? { command: chosen.command, cwd: chosen.cwd }
      : { command: '', cwd: null }
  }
  return { command: gate.command ?? '', cwd: null }
}

/** The end of each stream: test runners name what failed last, and Cargo and pytest do it on stdout. */
export function failedCheckOutput(run: { stdout: string; stderr: string }): string {
  const streams = [run.stderr, run.stdout].filter((text) => text.trim())
  const maxChars = Math.floor(1000 / streams.length) - 1
  return streams
    .map((text) => {
      // Redacted before it is cut, so a cut can't separate a secret from the name that marks it.
      const clean = redactDiagnostic(text.trim(), Number.POSITIVE_INFINITY)
      return clean.length > maxChars ? `…${clean.slice(1 - maxChars)}` : clean
    })
    .join('\n')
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
  members: readonly ScopeMember[],
  results: readonly MemberGateCheckResult[]
): string {
  const unavailable = results.filter((result) => result.outcome === 'unavailable')
  const commands = new Set(unavailable.flatMap((result) => result.command ?? []))
  const [command] = commands
  const wanted = unavailable.some((result) => result.check === 'test-fails-now') ? 'fail' : 'pass'
  const perMember = unavailable.map((result) => {
    const label =
      members.find((member) => member.memberKey === result.memberKey)?.label ?? result.memberKey
    const ran = commands.size > 1 && result.command ? ` ("${result.command}")` : ''
    return `${label}${ran}: ${firstLine(result.diagnostic, 200)}`
  })
  return [
    `Quirky could not run ${command && commands.size === 1 ? `"${command}"` : 'the check'} in these projects, so it did not see their tests ${wanted}.`,
    ...perMember
  ].join(' ')
}

/** Names a member inside a snapshot operation id, which the host caps at a 128-character token. */
export function snapshotOperationMember(memberKey: string): string {
  // attached members get keys like "attached:0:<repo uuid>::/Users/.../worktree", too long and with slashes.
  return /^[A-Za-z0-9:._-]{1,32}$/.test(memberKey)
    ? memberKey
    : `m${sha256Hex(memberKey).slice(0, 16)}`
}
