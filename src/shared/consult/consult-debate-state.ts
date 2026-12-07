// The authoritative state of a running debate, held on the lead's record. The debate-round journal
// item mirrors it for display. Cleared when the debate ends.

export const DEBATE_PHASES = ['lead-turn', 'peer-turn', 'summary', 'check', 'paused'] as const
export type DebatePhase = (typeof DEBATE_PHASES)[number]

export type AgentSessionDebate = {
  debateId: string
  /** `ResolvedPeer.key` of the peer debating the lead. */
  peerKey: string
  topic: string
  round: number
  rounds: number
  phase: DebatePhase
  wrapUp: boolean
  startedAt: number
}

const MAX_DEBATE_ID_LENGTH = 512
const MAX_DEBATE_TOPIC_LENGTH = 20_000

function boundedString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** The stored shape. `phase` is any non-empty string here, so a phase a newer build adds leaves
 *  the lead's chat readable; read it with `isDebatePhase`. */
export function isAgentSessionDebate(value: unknown): value is AgentSessionDebate {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const debate: Partial<Record<keyof AgentSessionDebate, unknown>> = value
  return (
    boundedString(debate.debateId, MAX_DEBATE_ID_LENGTH) &&
    boundedString(debate.peerKey, MAX_DEBATE_ID_LENGTH) &&
    typeof debate.topic === 'string' &&
    debate.topic.length <= MAX_DEBATE_TOPIC_LENGTH &&
    isCount(debate.round) &&
    isCount(debate.rounds) &&
    boundedString(debate.phase, MAX_DEBATE_ID_LENGTH) &&
    typeof debate.wrapUp === 'boolean' &&
    isCount(debate.startedAt)
  )
}

export function isDebatePhase(value: string): value is DebatePhase {
  return DEBATE_PHASES.some((phase) => phase === value)
}
