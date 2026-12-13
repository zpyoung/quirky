import type { AvatarSessionState } from '../../shared/avatar/avatar-types'
import { MERCURY_SUPERVISOR_AGENT, type MercuryProfileBlock } from '../../shared/mercury-profiles'
import type { AvatarChatAgent, AvatarMercuryPort } from './avatar-runtime-ports'

/** What a start does, decided from the avatar's state, its engine and that engine's readiness. */
export type AvatarStartPlan =
  /** Already up on the chosen engine. */
  | { kind: 'keep' }
  /** The chosen engine can't run now; `refusal` says why when Mercury refused it. */
  | { kind: 'down'; refusal: MercuryProfileBlock | 'unattended-unmetered' | null }
  | { kind: 'attach'; sessionId: string }
  | { kind: 'restart'; sessionId: string }
  /** The engine's own last chat, kept when you switched away from it. */
  | { kind: 'resume'; sessionId: string; providerSessionId: string }
  | { kind: 'fresh' }

export type AvatarStartFacts = {
  state: AvatarSessionState
  agent: AvatarChatAgent
  attached: boolean
  claudeEligible: boolean
  mercuryBlock: MercuryProfileBlock | null
  health: (sessionId: string) => 'alive' | 'crashed' | 'missing'
  /** You turned the avatar on or picked its engine. */
  ownerStart: boolean
  /** A Mercury avatar may also start without you, metered within the limits you set. */
  mercuryUnattended: boolean
}

export function avatarChatAgent(mercury: AvatarMercuryPort | undefined): AvatarChatAgent {
  return mercury?.engine() === 'mercury' ? MERCURY_SUPERVISOR_AGENT : 'claude'
}

/** The engine a recorded session ran on; state from before engines were recorded ran on Claude. */
export function avatarSessionEngine(state: AvatarSessionState): string {
  return state.engine ?? 'claude'
}

export function planAvatarStart(facts: AvatarStartFacts): AvatarStartPlan {
  const { state, agent } = facts
  if (agent === 'claude' ? !facts.claudeEligible : facts.mercuryBlock !== null) {
    return { kind: 'down', refusal: agent === 'claude' ? null : facts.mercuryBlock }
  }
  const sameEngine = avatarSessionEngine(state) === agent
  if (facts.attached && state.status !== 'down' && state.sessionId && sameEngine) {
    return { kind: 'keep' }
  }
  const own = sameEngine ? state.sessionId : null
  const health = own ? facts.health(own) : 'missing'
  if (own && health === 'alive') {
    return { kind: 'attach', sessionId: own }
  }
  // a Mercury chat's first turn is billed to your key, so without you it needs metered limits
  if (agent !== 'claude' && !facts.ownerStart && !facts.mercuryUnattended) {
    return { kind: 'down', refusal: 'unattended-unmetered' }
  }
  if (own && health === 'crashed') {
    return { kind: 'restart', sessionId: own }
  }
  const kept = sameEngine ? null : state.engineSessions?.[agent]
  return kept?.providerSessionId
    ? { kind: 'resume', sessionId: kept.sessionId, providerSessionId: kept.providerSessionId }
    : { kind: 'fresh' }
}

/** The state's per-engine chats with `sessionId` kept as `engine`'s last one. */
export function withEngineSession(
  state: AvatarSessionState,
  engine: string,
  sessionId: string,
  providerSessionId: string | null
): NonNullable<AvatarSessionState['engineSessions']> {
  return { ...state.engineSessions, [engine]: { sessionId, providerSessionId } }
}

/**
 * One engine switch, run inside the avatar's own queue: `write` records the engine only once the
 * live chat has no turn running or waiting, unless `stopRunning`. That chat is then kept as its
 * engine's last one and closed, and the avatar goes down for the start that follows. False means
 * nothing changed.
 */
export async function switchAvatarEngineWhenIdle(
  state: AvatarSessionState,
  write: () => void,
  stopRunning: boolean,
  ports: {
    busy: (sessionId: string) => Promise<boolean>
    retire: (engine: string, sessionId: string) => Promise<void>
    down: () => void
  }
): Promise<boolean> {
  const { sessionId, engine, status } = state
  const live = sessionId !== null && status !== 'down' ? sessionId : null
  if (live !== null && !stopRunning && (await ports.busy(live))) {
    return false
  }
  write()
  if (live !== null && engine) {
    await ports.retire(engine, live)
  }
  ports.down()
  return true
}
