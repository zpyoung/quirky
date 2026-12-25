// Which turns a trace saw begin but not settle, and how the host settles them once the agent's
// process is gone: with what the chat stored about each turn's end, and not at all without that.

import type {
  Known,
  TrajectoryEvent,
  TrajectoryOutcome
} from '../../packages/plugin-sdk/trajectory'
import type { AgentJournalTurnLifecycle } from '../../shared/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../shared/agent-session-turn-record'
import { agentTurnVerdict } from '../../shared/agent-turn-outcome'
import { traceToken, type HostTraceFact } from './trace-event-envelope'
import { PROCESS_EXITED, remember } from './trace-open-calls'

export type JournaledTurn = Pick<AgentJournalTurnLifecycle, 'turnId' | 'state' | 'outcome'>

/** Null while the stored turn has no end. */
function storedOutcome(turn: JournaledTurn): Known<TrajectoryOutcome> | null {
  if (turn.state === 'running') {
    return null
  }
  const outcome = readAgentJournalTurnOutcome(turn)
  const verdict = agentTurnVerdict({ state: turn.state, outcome })
  if (verdict === null || verdict === 'unconfirmed') {
    return { unknown: verdict === null ? 'no_verdict' : 'unverifiable' }
  }
  return verdict
}

export class TraceOpenTurns {
  /** The branch each open turn is on, by its name in the trace. */
  private readonly open = new Map<string, Known<string>>()
  private readonly settled = new Map<string, true>()

  seen({ type, scope }: TrajectoryEvent): void {
    const { turn, branch } = scope
    if (typeof turn !== 'string') {
      return
    }
    if (type === 'settlement') {
      this.open.delete(turn)
      remember(this.settled, turn, true)
    } else if ((type === 'usage' || type === 'tool') && !this.settled.has(turn)) {
      remember(this.open, turn, branch ?? { unknown: 'not_reported' })
    }
  }

  exited(journaled: readonly JournaledTurn[], fingerprintKey: string): HostTraceFact[] {
    return journaled.flatMap((stored): HostTraceFact[] => {
      const turn = traceToken(fingerprintKey, stored.turnId)
      const branch = this.open.get(turn)
      const outcome = storedOutcome(stored)
      if (branch === undefined || outcome === null) {
        return []
      }
      this.open.delete(turn)
      return [
        {
          name: `host-settlement:${turn}`,
          revision: 1,
          sequence: 1,
          observedAt: new Date().toISOString(),
          turn,
          branch,
          actor: 'host',
          span: `settlement-${turn}`.slice(0, 128),
          parentSpan: null,
          missing: ['harness_ending'],
          body: { type: 'settlement', target: 'turn', outcome },
          ...(outcome === 'interruption' ? { recovery: PROCESS_EXITED } : {})
        }
      ]
    })
  }
}
