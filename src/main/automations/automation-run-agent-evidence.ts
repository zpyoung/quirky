/** What an idle pane says about a run, judged as any agent turn sent at the run's dispatch. */
import type { AutomationRun } from '../../shared/automations-types'
import { AUTOMATION_AGENT_INTERRUPTED_ERROR } from '../../shared/automation-run-interrupted'
import {
  isTurnDoneSince,
  judgeIdleAgentTurn,
  type AgentTurnStatusRow
} from '../agent-turn-idle-verdict'

export { AGENT_START_GRACE_MS } from '../agent-turn-idle-verdict'

const MAX_REMEMBERED_INTERRUPTED_PANES = 512

export function createAutomationInterruptionHistory() {
  const interruptedAt = new Map<string, number>()
  return {
    record(paneKey: string, row: AgentTurnStatusRow) {
      const at = row.stateStartedAt
      if (
        !row.interrupted ||
        !isTurnDoneSince(row, 0) ||
        at <= (interruptedAt.get(paneKey) ?? -1)
      ) {
        return
      }
      interruptedAt.delete(paneKey)
      interruptedAt.set(paneKey, at)
      if (interruptedAt.size > MAX_REMEMBERED_INTERRUPTED_PANES) {
        const oldest = interruptedAt.keys().next()
        if (!oldest.done) {
          interruptedAt.delete(oldest.value)
        }
      }
    },
    interruptedTurnAt: (paneKey: string) => interruptedAt.get(paneKey)
  }
}

export type AutomationRunAgentEvidence = {
  /** Agent status rows for a pane, from hooks, OSC and titles alike. */
  getAgentStatusRowsForPane(paneKey: string): readonly AgentTurnStatusRow[]
  interruptedTurnAt?(paneKey: string): number | undefined
  /** The names the run's agent command may run under, to tell its refusal from its output. */
  agentCommandsForRun(run: AutomationRun): readonly string[]
}

export type IdleRunVerdict =
  | { kind: 'completed' }
  | { kind: 'failed'; error: string }
  /** An idle shell that may not have started the agent yet. */
  | { kind: 'wait' }

function rememberedInterruption(
  evidence: AutomationRunAgentEvidence,
  run: AutomationRun,
  sentAt: number
): number | undefined {
  const at = run.terminalPaneKey ? evidence.interruptedTurnAt?.(run.terminalPaneKey) : undefined
  return at !== undefined && at >= sentAt ? at : undefined
}

export function judgeIdleRun(
  evidence: AutomationRunAgentEvidence,
  run: AutomationRun,
  tail: readonly string[],
  runStartedAt: number,
  now: number
): IdleRunVerdict {
  const sentAt = run.dispatchedAt ?? runStartedAt
  if (rememberedInterruption(evidence, run, sentAt) !== undefined) {
    return { kind: 'failed', error: AUTOMATION_AGENT_INTERRUPTED_ERROR }
  }
  const verdict = judgeIdleAgentTurn(
    {
      rows: run.terminalPaneKey ? evidence.getAgentStatusRowsForPane(run.terminalPaneKey) : [],
      // A reused pane's earlier `done` ended before this run's prompt went in.
      sentAt,
      tail,
      readAgentCommands: () => evidence.agentCommandsForRun(run)
    },
    now
  )
  if (verdict.kind === 'failed') {
    return {
      kind: 'failed',
      error: `Automation agent did not start; this host could not run its command (${verdict.missingCommandLine}).`
    }
  }
  if (verdict.kind === 'completed' && verdict.interrupted) {
    return { kind: 'failed', error: AUTOMATION_AGENT_INTERRUPTED_ERROR }
  }
  return verdict.kind === 'completed' ? { kind: 'completed' } : verdict
}

/** The run's verdict once the agent reported its turn done at least `heldForMs` ago and no row of its pane says otherwise; null until then. Decided from one read of the rows, so a row cleared afterwards cannot change it. */
export function judgeHeldRunTurn(
  evidence: AutomationRunAgentEvidence,
  run: AutomationRun,
  runStartedAt: number,
  now: number,
  heldForMs: number
): Exclude<IdleRunVerdict, { kind: 'wait' }> | null {
  const sentAt = run.dispatchedAt ?? runStartedAt
  const reportedAt = rememberedInterruption(evidence, run, sentAt)
  if (reportedAt !== undefined && now - reportedAt >= heldForMs) {
    return { kind: 'failed', error: AUTOMATION_AGENT_INTERRUPTED_ERROR }
  }
  const rows = (
    run.terminalPaneKey ? evidence.getAgentStatusRowsForPane(run.terminalPaneKey) : []
  ).filter((row) => !row.providerSessionOnly)
  const done = rows.filter((row) => isTurnDoneSince(row, sentAt))
  if (
    !rows.every((row) => row.state === 'done') ||
    !done.some((row) => now - row.stateStartedAt >= heldForMs)
  ) {
    return null
  }
  return done.some((row) => row.interrupted === true)
    ? { kind: 'failed', error: AUTOMATION_AGENT_INTERRUPTED_ERROR }
    : { kind: 'completed' }
}
