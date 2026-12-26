import { DatasetProblem } from '../dataset/case-store'
import type { CaseChange, ParticipantInputs } from '../dataset/evaluation-case'
import type { MeasuredTrial } from './measured-approval'
import { measuredStopOperationId, type MeasuredHosts } from './measured-launcher'
import type { TrialScorer } from './trial-ports'
import type { TrialResult } from './trial-result'
import type { PlannedTrial } from './trial-schedule'
import { millisecondsOf } from '../reviews/chat-review'

type FoundChat = Extract<Awaited<ReturnType<MeasuredHosts['readChat']>>, { found: true }>

export type SealOutcome = 'sealed' | 'spoiled' | 'failed' | 'pending'

export type SealSaved = {
  change: CaseChange | null
  ended: 'answered' | 'timed-out'
  durationMs: number | null
  spendMicros: number | null
  inputDigest: string
  at: number
}

/** The store and host operations sealing one session needs, so tests can fake them at this seam. */
export type MeasuredSealDeps = {
  hosts: Pick<MeasuredHosts, 'readChat' | 'stop'>
  projectKey: string
  loadRow(reference: string): MeasuredTrial | null
  saveRow(row: MeasuredTrial): void
  participantOf(taskId: string): ParticipantInputs | null
  inputDigestOf(taskId: string): string | null
  collect(workspaceId: string, inputs: ParticipantInputs): Promise<CaseChange | null>
  saveRecording(row: MeasuredTrial, saved: SealSaved): void
  closeWorkspace(workspaceId: string): Promise<void>
  now(): number
}

/** Why sealing this chat cannot count, or null when it can. The start-time problem wins. */
export function measuredSpoilage(row: MeasuredTrial, chat: FoundChat): string | null {
  if (row.problem) {
    return row.problem
  }
  if (chat.refusal) {
    return 'tools_not_limited'
  }
  if (chat.undelivered) {
    return 'prompt_not_delivered'
  }
  if (chat.hasOtherMessages) {
    return 'other_messages'
  }
  const turn = chat.newestTurn
  if (turn && turn.outcome !== 'running' && turn.operationId !== row.sendOperationId) {
    return 'other_messages'
  }
  return null
}

function chatDurationMs(chat: FoundChat): number | null {
  const start = millisecondsOf(chat.startedAt)
  const end = millisecondsOf(chat.endedAt)
  return start === null || end === null ? null : Math.max(0, end - start)
}

/**
 * Ends the agent for good, then saves what it changed and closes its workspace. Nothing is
 * collected while the agent could still write, and the recording is saved before the folder is
 * deleted, so a crash at any point leaves one or the other. Repeating it changes nothing.
 */
export async function sealMeasuredTrial(
  deps: MeasuredSealDeps,
  reference: string
): Promise<SealOutcome> {
  const row = deps.loadRow(reference)
  if (!row) {
    return 'failed'
  }
  if (row.phase === 'sealed' || row.phase === 'spoiled' || row.phase === 'failed') {
    await deps.closeWorkspace(row.workspaceId).catch(() => {})
    return row.phase === 'sealed' ? 'sealed' : row.phase
  }
  const read = (): Promise<FoundChat | null> =>
    deps.hosts
      .readChat({ projectKey: deps.projectKey, sessionId: reference })
      .then((chat) => (chat.found ? chat : null))
      .catch(() => null)
  let chat = await read()
  if (!chat) {
    deps.saveRow({
      ...row,
      phase: 'failed',
      problem: row.problem ?? 'session_lost',
      at: deps.now()
    })
    return 'failed'
  }
  if (!(chat.state === 'ended' && chat.agentEnded)) {
    await deps.hosts
      .stop({
        operationId: measuredStopOperationId(row.sendOperationId),
        projectKey: deps.projectKey,
        sessionId: reference
      })
      .catch(() => null)
    const stopped = await read()
    if (stopped && stopped.state === 'ended' && stopped.agentEnded) {
      chat = stopped
    } else {
      return 'pending'
    }
  }
  const durationMs = chatDurationMs(chat)
  const spendMicros = chat.cost.micros
  const problem = measuredSpoilage(row, chat)
  if (problem) {
    deps.saveRow({
      ...row,
      phase: 'spoiled',
      problem,
      spendMicros,
      durationMs,
      inputDigest: row.inputDigest ?? deps.inputDigestOf(row.caseId),
      at: deps.now()
    })
    await deps.closeWorkspace(row.workspaceId).catch(() => {})
    return 'spoiled'
  }
  const inputs = deps.participantOf(row.caseId)
  const inputDigest = deps.inputDigestOf(row.caseId)
  if (!inputs || !inputDigest) {
    deps.saveRow({
      ...row,
      phase: 'failed',
      problem: 'case_withdrawn',
      spendMicros,
      durationMs,
      at: deps.now()
    })
    await deps.closeWorkspace(row.workspaceId).catch(() => {})
    return 'failed'
  }
  let change: CaseChange | null
  try {
    change = await deps.collect(row.workspaceId, inputs)
  } catch (error) {
    if (!(error instanceof DatasetProblem)) {
      throw error
    }
    deps.saveRow({
      ...row,
      phase: 'failed',
      problem: error.reason,
      spendMicros,
      durationMs,
      inputDigest,
      at: deps.now()
    })
    await deps.closeWorkspace(row.workspaceId).catch(() => {})
    return 'failed'
  }
  deps.saveRecording(row, {
    change,
    ended: chat.limits?.endedBy === 'time' ? 'timed-out' : 'answered',
    durationMs,
    spendMicros,
    inputDigest,
    at: deps.now()
  })
  deps.saveRow({
    ...row,
    phase: 'sealed',
    problem: null,
    spendMicros,
    durationMs,
    inputDigest,
    at: deps.now()
  })
  await deps.closeWorkspace(row.workspaceId).catch(() => {})
  return 'sealed'
}

export type MeasuredScorerDeps = {
  seal(trial: PlannedTrial, reference: string): Promise<SealOutcome>
  rowFor(trial: PlannedTrial, reference: string): MeasuredTrial | null
  base(trial: PlannedTrial, reference: string): Promise<TrialResult | null>
  infrastructure(trial: PlannedTrial, problem: string, row: MeasuredTrial | null): TrialResult
}

/** Seals first, then judges the sealed change with the recorded lane's scorer. */
export function measuredScorer(deps: MeasuredScorerDeps): TrialScorer {
  return {
    async score(trial, reference) {
      const outcome = await deps.seal(trial, reference).catch(() => 'pending' as const)
      if (outcome === 'pending') {
        return null
      }
      if (outcome === 'sealed') {
        return deps.base(trial, reference)
      }
      const row = deps.rowFor(trial, reference)
      return deps.infrastructure(trial, row?.problem ?? 'session_lost', row)
    }
  }
}
