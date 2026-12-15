import type { AvatarSessionState } from '../../shared/avatar/avatar-types'
import { MERCURY_SUPERVISOR_AGENT, type MercuryProfileBlock } from '../../shared/mercury-profiles'
import type { AvatarChatAgent, AvatarMercuryPort, AvatarSessionHost } from './avatar-runtime-ports'
import { runningAvatarTurn, sendOpenedTurn, type AvatarJournalPage } from './avatar-turn-reading'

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

/** The state's per-engine chats without `engine`'s saved session. */
export function withoutEngineSession(
  state: AvatarSessionState,
  engine: string
): AvatarSessionState['engineSessions'] {
  if (!state.engineSessions || !(engine in state.engineSessions)) {
    return state.engineSessions
  }
  const { [engine]: _removed, ...rest } = state.engineSessions
  return Object.keys(rest).length > 0 ? rest : undefined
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
  if (sessionId !== null && engine) {
    await ports.retire(engine, sessionId)
  }
  ports.down()
  return true
}

export type MercuryConnectionSwitchPlan = {
  /** Live Mercury session to check for active or queued work before switching; null if idle/down. */
  busySessionId: string | null
  /** Current Mercury session to close cleanly before `write()`; null if none or running Claude. */
  closeSessionId: string | null
  /** Mercury session whose unsent queue cards must be held and which is retired or resumed. */
  mercurySessionId: string | null
  /** Whether `state.sessionId` itself is the Mercury session being switched. */
  currentIsMercury: boolean
}

export function planMercuryConnectionSwitch(
  state: AvatarSessionState
): MercuryConnectionSwitchPlan {
  const currentIsMercury =
    state.sessionId !== null && avatarSessionEngine(state) === MERCURY_SUPERVISOR_AGENT
  const mercurySessionId = currentIsMercury
    ? state.sessionId
    : (state.engineSessions?.[MERCURY_SUPERVISOR_AGENT]?.sessionId ?? null)
  return {
    busySessionId: currentIsMercury && state.status !== 'down' ? state.sessionId : null,
    closeSessionId: currentIsMercury ? state.sessionId : null,
    mercurySessionId,
    currentIsMercury
  }
}

/**
 * One Mercury connection switch, run inside the avatar's own queue. Refuses when busy without
 * mutating state or calling `write`. Closes any live Mercury session before `write` so the old
 * owner can retire. Hold unsent cards before changing the route, even if the write later fails.
 */
export async function switchAvatarMercuryConnectionWhenIdle(
  state: AvatarSessionState,
  shareHistory: boolean,
  write: () => Promise<void>,
  ports: {
    busy: (sessionId: string | null) => Promise<boolean>
    beforeWrite: (sessionId: string | null) => Promise<void>
    onWriteRejected: (sessionId: string | null) => Promise<void>
    holdUnsent: (mercurySessionId: string) => Promise<void>
    commit: (plan: MercuryConnectionSwitchPlan, shareHistory: boolean) => Promise<void>
  }
): Promise<boolean> {
  const plan = planMercuryConnectionSwitch(state)
  if (await ports.busy(plan.busySessionId)) {
    return false
  }
  try {
    await ports.beforeWrite(plan.closeSessionId)
    if (plan.mercurySessionId !== null) {
      await ports.holdUnsent(plan.mercurySessionId)
    }
    await write()
  } catch (error) {
    await ports.onWriteRejected(plan.closeSessionId)
    throw error
  }
  await ports.commit(plan, shareHistory)
  return true
}

/** Persist the safe restart choice before publishing a connection that can see the next prompt. */
export function stateForMercurySwitch(
  state: AvatarSessionState,
  share: boolean
): AvatarSessionState {
  const { currentIsMercury } = planMercuryConnectionSwitch(state)
  const next = { ...state }
  if (currentIsMercury) {
    next.status = 'down'
    next.downReason = 'disabled'
    next.restarts = []
    next.turnOriginsByTurnId = {}
    next.pendingWakes = {}
    if (!share) {
      next.sessionId = null
      next.providerSessionId = null
      next.tabId = null
    }
  }
  if (!share) {
    next.engineSessions = withoutEngineSession(state, MERCURY_SUPERVISOR_AGENT)
  }
  return next
}

/** A failed hold must leave the old destination in effect. */
export async function holdAvatarCards(host: AvatarSessionHost, sessionId: string): Promise<void> {
  if (!host.conversationJournal) {
    throw new Error('Cannot review queued Avatar messages on this host.')
  }
  const journal = await host.conversationJournal(sessionId)
  for (const row of journal.queuedMessages.list()) {
    if (row.state !== 'waiting') {
      continue
    }
    const held = await journal.queuedMessages.returnUnsent(
      row,
      'Mercury connection changed. Review before sending.'
    )
    if (!held) {
      throw new Error('The Avatar queue changed. Review the messages and try again.')
    }
  }
}

/** Only wake IDs inherited from a previous process need journal reconciliation. */
export function remainingAvatarWakes(
  loaded: Set<string>,
  pending: AvatarSessionState['pendingWakes'],
  page: AvatarJournalPage,
  working: boolean
): AvatarSessionState['pendingWakes'] | null {
  if (loaded.size === 0) {
    return null
  }
  const running = runningAvatarTurn(page)
  let remaining: typeof pending | null = null
  for (const opId of loaded) {
    const submission = page.submissions.find((entry) => entry.clientMessageId === opId)
    const stillRunning = running !== null && sendOpenedTurn(running, opId, page.submissions)
    if (
      submission?.dispatchState === 'rejected' ||
      (submission?.dispatchState === 'accepted' && !stillRunning) ||
      (!working && running === null && submission === undefined)
    ) {
      loaded.delete(opId)
      remaining ??= { ...pending }
      delete remaining[opId]
    }
  }
  return remaining
}
