import type { PtyIncarnationId } from '../../shared/pty-incarnation'
import type { WriteSettlement } from '../../shared/pty-write-settlement'
import type { PtyDataEvent } from '../providers/pty-provider-events'
import type { PtySpawnOptions } from '../providers/pty-provider-contract'
import type { PtySpawnResult } from '../providers/pty-spawn-result'

/**
 * Moves live terminal sessions from one daemon-client implementation to a replacement without
 * restarting any PTY. The cursor is `PtySpawnResult.providerSequence` at attach plus
 * `PtyDataEvent.seq` on the stream; the old client's confirmed sequence is the point the new
 * client must have reached before the old one lets go.
 */

export type HandoffSession = {
  sessionId: string
  /** Owner the persisted record expects; the new client must attach to exactly this process. */
  expectedIncarnationId: PtyIncarnationId | undefined
  /** True while a spawn for this id has not yet replied; its owner is not yet knowable. */
  spawning: boolean
  /** Provider-hosted (SSH relay) PTY; handed off through the same interface and rules. */
  remote: boolean
  cols: number
  rows: number
}

export type HandoffCapabilities = {
  /** What is being replaced; a daemon change that cannot hand off needs the isolated host. */
  change: 'client' | 'daemon'
  daemonSupportsAttachOnly: boolean
  newClientSupportsAttachOnly: boolean
}

export type HandoffRefusalReason =
  | 'daemon_lacks_attach_only'
  | 'new_client_lacks_attach_only'
  | 'no_stream_cursor'
  | 'spawn_in_progress'

export type HandoffAbortReason =
  | 'attach_failed'
  | 'attached_new_process'
  | 'owner_mismatch'
  | 'sequence_unavailable'
  | 'sequence_generation_reset'
  | 'sequence_not_caught_up'

export type HandoffDecision =
  | { sessionId: string; action: 'handoff' }
  | { sessionId: string; action: 'refuse'; reason: HandoffRefusalReason }

export type HandoffRoute = 'handoff' | 'handoff-partial' | 'isolated-host'

export type HandoffPlan = {
  decisions: HandoffDecision[]
  route: HandoffRoute
}

/** The subset of the provider surface a handoff drives; named after the real client methods. */
export type HandoffClient = {
  spawn(
    opts: Pick<
      PtySpawnOptions,
      | 'cols'
      | 'rows'
      | 'sessionId'
      | 'attachOnly'
      | 'expectedIncarnationId'
      | 'expectedIncarnationIsAuthoritative'
    >
  ): Promise<PtySpawnResult>
  write(id: string, data: string): boolean | void
  writeWithSettlement(id: string, data: string): WriteSettlement | Promise<WriteSettlement>
  onData(callback: (payload: PtyDataEvent) => void): () => void
  /** Highest stream sequence this client has delivered downstream; null when it cannot prove one. */
  getConfirmedSequence(id: string): number | null
  /** Stops this client's attachment without ending the PTY. */
  detach(id: string): void
}

export type HandoffInputRouter = {
  write(id: string, data: string): boolean | void
  writeWithSettlement(id: string, data: string): WriteSettlement | Promise<WriteSettlement>
  /** Sends every later write for `id` to the new client. Called once per session, at confirmation. */
  switchToNewClient(id: string): void
}

export type HandoffSessionResult =
  | {
      sessionId: string
      status: 'handed-off'
      /** Stream events the new client saw past the old client's confirmed sequence. */
      replay: PtyDataEvent[]
    }
  | { sessionId: string; status: 'refused'; reason: HandoffRefusalReason }
  | { sessionId: string; status: 'aborted'; reason: HandoffAbortReason }

export type HandoffReport = {
  route: HandoffRoute
  results: HandoffSessionResult[]
}

/**
 * Decides per session whether a handoff can be proven safe. A daemon change with any refusal
 * routes to the isolated host, because the daemon cannot be swapped under live sessions.
 */
export function planHandoff(
  sessions: readonly (HandoffSession & { confirmedSequence: number | null })[],
  capabilities: HandoffCapabilities
): HandoffPlan {
  const decisions = sessions.map((session): HandoffDecision => {
    const reason = refusalReason(session, capabilities)
    return reason
      ? { sessionId: session.sessionId, action: 'refuse', reason }
      : { sessionId: session.sessionId, action: 'handoff' }
  })
  const refused = decisions.some((decision) => decision.action === 'refuse')
  const handsOff = decisions.some((decision) => decision.action === 'handoff')
  if (!refused) {
    return { decisions, route: 'handoff' }
  }
  if (capabilities.change === 'daemon' || !handsOff) {
    return { decisions, route: 'isolated-host' }
  }
  return { decisions, route: 'handoff-partial' }
}

function refusalReason(
  session: HandoffSession & { confirmedSequence: number | null },
  capabilities: HandoffCapabilities
): HandoffRefusalReason | null {
  if (!capabilities.daemonSupportsAttachOnly) {
    return 'daemon_lacks_attach_only'
  }
  if (!capabilities.newClientSupportsAttachOnly) {
    return 'new_client_lacks_attach_only'
  }
  if (session.spawning) {
    return 'spawn_in_progress'
  }
  if (session.confirmedSequence === null) {
    return 'no_stream_cursor'
  }
  return null
}

/**
 * Routes input so each write reaches exactly one client: the old one until a session's handoff
 * is confirmed, the new one afterwards. The switch is synchronous, so no write straddles it.
 */
export function createHandoffInputRouter(clients: {
  oldClient: Pick<HandoffClient, 'write' | 'writeWithSettlement'>
  newClient: Pick<HandoffClient, 'write' | 'writeWithSettlement'>
}): HandoffInputRouter {
  const switched = new Set<string>()
  const target = (id: string): Pick<HandoffClient, 'write' | 'writeWithSettlement'> =>
    switched.has(id) ? clients.newClient : clients.oldClient
  return {
    write: (id, data) => target(id).write(id, data),
    writeWithSettlement: (id, data) => target(id).writeWithSettlement(id, data),
    switchToNewClient: (id) => {
      switched.add(id)
    }
  }
}

/**
 * Attaches the new client to each supported session without spawning or writing, verifies it
 * landed on the expected owner and has caught up to the old client's confirmed sequence, then
 * switches input and detaches the old client. Any mismatch leaves the old client attached and
 * the session untouched; the PTY process is never signalled.
 */
export async function runHandoff(args: {
  oldClient: HandoffClient
  newClient: HandoffClient
  sessions: readonly HandoffSession[]
  capabilities: HandoffCapabilities
  input: HandoffInputRouter
}): Promise<HandoffReport> {
  const { oldClient, newClient, sessions, capabilities, input } = args
  const plan = planHandoff(
    sessions.map((session) => ({
      ...session,
      confirmedSequence: oldClient.getConfirmedSequence(session.sessionId)
    })),
    capabilities
  )
  const bySession = new Map(sessions.map((session) => [session.sessionId, session]))
  const results: HandoffSessionResult[] = []
  for (const decision of plan.decisions) {
    const session = bySession.get(decision.sessionId)
    if (decision.action === 'refuse' || !session) {
      results.push({
        sessionId: decision.sessionId,
        status: 'refused',
        reason: decision.action === 'refuse' ? decision.reason : 'no_stream_cursor'
      })
      continue
    }
    results.push(await handOffSession(session, oldClient, newClient, input))
  }
  return { route: plan.route, results }
}

async function handOffSession(
  session: HandoffSession,
  oldClient: HandoffClient,
  newClient: HandoffClient,
  input: HandoffInputRouter
): Promise<HandoffSessionResult> {
  const { sessionId } = session
  const aborted = (reason: HandoffAbortReason): HandoffSessionResult => {
    newClient.detach(sessionId)
    return { sessionId, status: 'aborted', reason }
  }
  const buffered: PtyDataEvent[] = []
  const stopListening = newClient.onData((event) => {
    if (event.id === sessionId) {
      buffered.push(event)
    }
  })
  try {
    let attached: PtySpawnResult
    try {
      attached = await newClient.spawn({
        sessionId,
        cols: session.cols,
        rows: session.rows,
        attachOnly: true,
        expectedIncarnationId: session.expectedIncarnationId,
        expectedIncarnationIsAuthoritative: session.expectedIncarnationId !== undefined
      })
    } catch {
      return aborted('attach_failed')
    }
    if (
      attached.id !== sessionId ||
      attached.isReattach !== true ||
      attached.exitedBeforeSpawnReply
    ) {
      return aborted('attached_new_process')
    }
    if (
      session.expectedIncarnationId === undefined ||
      attached.incarnationId !== session.expectedIncarnationId
    ) {
      return aborted('owner_mismatch')
    }
    const cursor = attached.providerSequence
    const confirmed = oldClient.getConfirmedSequence(sessionId)
    if (!cursor || confirmed === null) {
      return aborted('sequence_unavailable')
    }
    if (cursor.generation !== 'continued') {
      return aborted('sequence_generation_reset')
    }
    const reached = buffered.reduce((max, event) => Math.max(max, event.seq ?? max), cursor.value)
    if (reached < confirmed) {
      return aborted('sequence_not_caught_up')
    }
    // switching and detaching run without an await between them so no write lands in the gap
    input.switchToNewClient(sessionId)
    oldClient.detach(sessionId)
    return {
      sessionId,
      status: 'handed-off',
      replay: buffered.filter((event) => event.seq !== undefined && event.seq > confirmed)
    }
  } finally {
    stopListening()
  }
}
