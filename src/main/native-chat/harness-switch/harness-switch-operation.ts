// Switching a native chat to another harness: ends the live segment, makes another agent's segment
// live, and records where it happened. Nothing is sent to a model; the next conversational send
// carries the handoff (`harness-switch-handoff-delivery`).
//
// The step runs inside the session's serialize, with the under-serialize forms of the stop and
// close the host's own lifetime uses. The target agent is claimed to start inside that step and
// awaited outside it (`harness-switch-start`), so a start that fails undoes the switch before
// anything was typed.

import { randomUUID } from 'node:crypto'
import {
  chatModelSupportsAutoMode,
  closestPermissionModeWithin,
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../../../shared/agent-chat-permission-mode'
import type { AgentSessionAccountHome } from '../../../shared/agent-session-account-home'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import {
  MAX_AGENT_SESSION_CARRIED_PROMPTS,
  type AgentSessionCarriedPrompt,
  type AgentSessionPendingHandoff
} from '../../../shared/agent-session-segment'
import {
  switchItemIdentity,
  type AgentJournalSwitchItem
} from '../../../shared/agent-session-switch-item'
import type { AgentSessionWireRefusal } from '../../../shared/agent-session-wire'
import { isLiveChildWork } from '../../../shared/agent-status-child-work-liveness'
import type { AgentChildWorkView } from '../../../shared/agent-status-child-work-view'
import type {
  AgentSessionSwitchBackgroundSummary,
  AgentSessionSwitchHarnessParams,
  AgentSessionSwitchHarnessResult
} from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import type { AgentSessionSegmentSwitchPlan } from '../../runtime/agent-session-record-store'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { StructuredAgentSessionStartClaim } from '../agent-session-wire/structured-agent-session-agent-start'
import { hostStructuredAgentSessionCurrentWork } from '../agent-session-wire/structured-agent-session-host-current-work'
import {
  holdClosedStructuredAgentSessionSends,
  type StructuredAgentSessionStopEnding
} from '../agent-session-wire/structured-agent-session-host-lifetime'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../agent-session-wire/structured-agent-session-host-types'
import { limitedAgentSessionRefusal } from '../agent-session-wire/structured-agent-session-limits'
import { structuredAgentSessionConversationFence } from '../agent-session-wire/structured-agent-session-provider-child'
import { adapterSupportsCreateIfDeclared } from '../agent-session-wire/structured-agent-session-provider-support'
import {
  admitHarnessSwitch,
  recordHarnessSwitchResult,
  recordHarnessSwitchUnknown,
  type HarnessSwitchAnswer,
  type HarnessSwitchCaller
} from './harness-switch-admission'
import {
  pendingHandoffPrompts,
  unapprovedPlanDraft,
  undeliveredSubmissionKeys
} from './harness-switch-handoff-delivery'
import { planTarget, type PlannedTarget } from './harness-switch-target'
import { newSegmentId, settleSwitchStart, type StartingSwitch } from './harness-switch-start'
import {
  leaseReleasedAfterExit,
  reopenUnderLiveAgent,
  undoSwitch,
  type SwitchUndo
} from './harness-switch-undo'

export { newSegmentId }

/** What the operation needs of the host that owns the chat, named so it cannot grow unnoticed. */
export type HarnessSwitchHost = {
  deps: StructuredAgentSessionHostDeps
  sessions: Map<string, StructuredAgentSessionHostSession>
  now: () => number
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  /** Opens the conversation when closed; for a caller inside the session's serialize. */
  open: (
    sessionId: string,
    options?: { harnessRebind?: true }
  ) => Promise<StructuredAgentSessionHostSession | null>
  /** Drops the open conversation; for a caller inside the session's serialize. */
  closeConversation: (sessionId: string) => Promise<boolean>
  stopAgent: (sessionId: string, ending: StructuredAgentSessionStopEnding) => Promise<void>
  reconcileLeases: (sessionId: string) => Promise<AgentSessionWireRefusal | null>
  readChildWork: (sessionId: string) => readonly AgentChildWorkView[] | undefined
  childWorkOpen: (sessionId: string) => boolean
  isStarting?: (sessionId: string) => boolean
  /** Claims the agent's start on the session's lane; its outcome is awaited outside. */
  claimAgent: (sessionId: string) => StructuredAgentSessionStartClaim
  publishStatus: (sessionId: string) => void
  /** What a switch answered, by caller and operation id, for an identical retry. Held by the host so
   *  it outlives one call. */
  answers: Map<string, SwitchResult>
}

/** What only the caller's runtime knows. */
export type HarnessSwitchPorts = {
  /** The account a launch of `agent` would pin on this host right now. */
  resolveAccountHome: (agent: StructuredAgentId) => Promise<AgentSessionAccountHome>
  /** Whether a segment's own account still exists on this host. */
  accountHomeResolves: (accountHome: AgentSessionAccountHome) => Promise<boolean>
}

type SwitchResult = AgentSessionSwitchHarnessResult
type RefusedResult = Extract<SwitchResult, { status: 'refused' }>

type Committed = { kind: 'done'; result: SwitchResult } | ({ kind: 'starting' } & StartingSwitch)

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const refused = (reason: RefusedResult['reason'], detail?: string): RefusedResult => ({
  status: 'refused',
  reason,
  ...(detail === undefined ? {} : { detail })
})

const done = (result: SwitchResult): Committed => ({ kind: 'done', result })

/** Moves the chat to `params.agent`; the answer says whether it did, what is in the way, or why not.
 *  A call the host's mutation admission turns away is answered with that refusal. */
export async function switchStructuredAgentSessionHarness(
  host: HarnessSwitchHost,
  ports: HarnessSwitchPorts,
  params: AgentSessionSwitchHarnessParams,
  caller: HarnessSwitchCaller
): Promise<HarnessSwitchAnswer> {
  const { sessionId } = params.envelope
  const committed = await host.serialize(sessionId, async () => {
    const admission = await admitHarnessSwitch(host, caller, params)
    if (admission.kind === 'answered') {
      return admission
    }
    try {
      const step = await commitSwitch(host, ports, params, !caller.paired)
      if (step.kind === 'done') {
        await recordHarnessSwitchResult(host, caller, params, step.result)
      }
      return step
    } catch (error) {
      await recordHarnessSwitchUnknown(host, caller, params)
      throw error
    }
  })
  if (committed.kind === 'answered') {
    return committed.answer
  }
  if (committed.kind === 'done') {
    return committed.result
  }
  const result = await settleSwitchStart(host, ports, committed)
  await recordHarnessSwitchResult(host, caller, params, result)
  return result
}

type SwitchTarget = Pick<
  AgentSessionSwitchHarnessParams,
  'agent' | 'options' | 'interrupt' | 'carryPrompts'
> & {
  envelope: { sessionId: string }
}

export type QueuedHarnessSwitchResult =
  | { status: 'ready' | 'wait' | 'changed' }
  | { status: 'refused'; reason: string }

/** Resolve the runtime's account off-lane; only a still-current idle queue head may commit. */
export async function switchHarnessForQueuedMessage(
  host: HarnessSwitchHost,
  ports: HarnessSwitchPorts,
  sessionId: string,
  journal: AgentSessionJournal,
  agent: StructuredAgentId,
  stillNext: () => boolean
): Promise<QueuedHarnessSwitchResult> {
  const record = host.deps.store.getRecord(sessionId)
  if (!record || host.sessions.get(sessionId)?.journal !== journal) {
    return { status: 'changed' }
  }
  if (record.provider === agent) {
    return { status: 'ready' }
  }
  if (
    host.isStarting?.(sessionId) ||
    backgroundSummaries(host.readChildWork(sessionId), host.childWorkOpen(sessionId)).length
  ) {
    return { status: 'wait' }
  }
  const options = {
    envelope: { sessionId },
    agent,
    interrupt: 'none',
    carryPrompts: false
  } as const
  const sequence = journal.cursor().sequence
  const planned = await planTarget(host, ports, record, options, journal.snapshot())
  return host.serialize(sessionId, async () => {
    if (
      !stillNext() ||
      journal.cursor().sequence !== sequence ||
      host.deps.store.getRecord(sessionId)?.liveSegmentId !== record.liveSegmentId
    ) {
      return { status: 'changed' }
    }
    // A queued send is not a new local permission choice when it eventually switches engines.
    const committed = await commitSwitch(host, ports, options, false, planned)
    if (committed.kind === 'starting') {
      throw new Error('a queued harness switch must start through delivery')
    }
    switch (committed.result.status) {
      case 'switched':
        return { status: 'ready' }
      case 'busy':
        return { status: 'wait' }
      case 'refused':
        return { status: 'refused', reason: committed.result.detail ?? committed.result.reason }
    }
  })
}

async function commitSwitch(
  host: HarnessSwitchHost,
  ports: HarnessSwitchPorts,
  params: SwitchTarget,
  canInheritFullAccess: boolean,
  queuedTarget?: PlannedTarget | { refusal: RefusedResult }
): Promise<Committed> {
  const { sessionId } = params.envelope
  const { store, adapter, agents } = host.deps
  const record = store.getRecord(sessionId)
  if (!record) {
    return done(refused('session-not-found'))
  }
  if (record.provider === params.agent) {
    return done(refused('same-agent'))
  }
  const limited = limitedAgentSessionRefusal(record)
  if (limited) {
    return done(refused('start-failed', limited.message))
  }
  if (
    agents.definition(params.agent) === null ||
    !adapterSupportsCreateIfDeclared(adapter, record.location, params.agent)
  ) {
    return done(refused('agent-unavailable'))
  }
  if (record.rewind?.phase === 'prepared' || record.rewind?.phase === 'provider-succeeded') {
    return done(refused('rewind-in-progress'))
  }
  const session = await host.open(sessionId)
  if (!session) {
    return done(refused('session-not-found'))
  }
  const unreconciled = await host.reconcileLeases(sessionId)
  if (unreconciled) {
    return done(refused('start-failed', unreconciled.message))
  }
  const work = hostStructuredAgentSessionCurrentWork({ store, sessions: host.sessions }, sessionId)
  const turnRunning = work?.working() ?? false
  const prompts = pendingHandoffPrompts(work?.actionablePrompts() ?? [], record.provider)
  const planDraft = unapprovedPlanDraft(session.journal.snapshot().items)
  const background = backgroundSummaries(
    host.readChildWork(sessionId),
    host.childWorkOpen(sessionId)
  )
  if (
    (params.interrupt === 'none' &&
      (turnRunning || background.length > 0 || (queuedTarget && host.isStarting?.(sessionId)))) ||
    (!params.carryPrompts && (work?.hasActionablePrompt() ?? false))
  ) {
    return done({
      status: 'busy',
      turnRunning,
      background,
      pendingPrompts: prompts.all
    })
  }
  if (queuedTarget && 'refusal' in queuedTarget) {
    return done(queuedTarget.refusal)
  }
  const refusal = await restChat(
    host,
    session,
    sessionId,
    turnRunning || background.length > 0 || prompts.all.length > 0,
    false
  )
  if (refusal) {
    return done(refusal)
  }
  return swapSegments(
    host,
    ports,
    params,
    session,
    prompts,
    planDraft,
    canInheritFullAccess,
    queuedTarget
  )
}

/** Settles what was queued and stops the agent with proof of its exit, leaving the lease released.
 *  A refusal when it could not. */
export async function restChat(
  host: HarnessSwitchHost,
  session: StructuredAgentSessionHostSession,
  sessionId: string,
  interrupting: boolean,
  markAsClosed = true
): Promise<RefusedResult | null> {
  const { logger, adapter } = host.deps
  await holdClosedStructuredAgentSessionSends(host.deps, sessionId, session.journal, {
    mark: markAsClosed || interrupting ? 'always' : 'settled'
  })
  try {
    // The person chose to stop what runs, so a turn this cuts is their Stop, as a close of the chat is.
    await host.stopAgent(
      sessionId,
      interrupting ? { cause: 'user-close' } : { cause: 'evict', resting: true }
    )
  } catch (error) {
    logger.warn('stopping the agent for a harness switch failed', {
      scope: 'harness-switch',
      sessionId,
      error
    })
    return refused('start-failed', 'The current agent did not stop.')
  }
  adapter.acknowledgeSessionRelease?.(sessionId)
  return (await leaseReleasedAfterExit(host, sessionId))
    ? null
    : refused('start-failed', 'The current agent has not released the chat.')
}

async function swapSegments(
  host: HarnessSwitchHost,
  ports: HarnessSwitchPorts,
  params: SwitchTarget,
  session: StructuredAgentSessionHostSession,
  prompts: ReturnType<typeof pendingHandoffPrompts>,
  planDraft: string | null,
  canInheritFullAccess: boolean,
  queuedTarget?: PlannedTarget
): Promise<Committed> {
  const { sessionId } = params.envelope
  const { store } = host.deps
  const live = store.getRecord(sessionId)
  if (!live) {
    return done(refused('session-not-found'))
  }
  const snapshot = session.journal.snapshot()
  const planned = queuedTarget ?? (await planTarget(host, ports, live, params, snapshot))
  if ('refusal' in planned) {
    return done(planned.refusal)
  }
  const fromSegmentId = live.liveSegmentId ?? newSegmentId()
  const toSegmentId = planned.resume?.segmentId ?? newSegmentId()
  const currentMode = isAgentChatPermissionMode(live.permissionMode) ? live.permissionMode : 'ask'
  const landedMode: AgentChatPermissionMode =
    planDraft === null
      ? closestPermissionModeWithin(
          currentMode,
          params.agent,
          undefined,
          chatModelSupportsAutoMode(planned.models ?? [], planned.options?.model),
          canInheritFullAccess
        )
      : 'ask'
  const identity = switchItemIdentity(nextSwitchOrdinal(session.journal))
  const switchItemId = agentJournalItemKey(identity)
  const owed = live.pendingHandoff ?? null
  const pendingHandoff: AgentSessionPendingHandoff = {
    switchItemId,
    kind: planned.resume ? 'catch-up' : 'full',
    sinceItemId: planned.resume ? planned.resume.endedAfterItemId : null,
    untilItemId: null,
    carriedPrompts: distinctPrompts([...(owed?.carriedPrompts ?? []), ...prompts.carried]).slice(
      0,
      MAX_AGENT_SESSION_CARRIED_PROMPTS
    ),
    planDraft: planDraft === null ? (owed?.planDraft ?? null) : { text: planDraft }
  }
  const undelivered = undeliveredSubmissionKeys(snapshot.submissions)
  const plan: AgentSessionSegmentSwitchPlan = {
    outgoingSegmentId: fromSegmentId,
    // A handoff still owed never reached this agent, so it knows nothing past where that one starts.
    endedAfterItemId: owed
      ? owed.sinceItemId
      : (snapshot.items.findLast(
          (item) => isRootAgentJournalItem(item) && !undelivered.has(item.itemId)
        )?.itemId ?? null),
    target: planned.resume
      ? {
          kind: 'resume',
          segmentId: toSegmentId,
          ...(params.options ? { options: params.options } : {}),
          permissionMode: landedMode
        }
      : {
          kind: 'fresh',
          segmentId: toSegmentId,
          provider: params.agent,
          accountHome: planned.accountHome,
          ...(planned.options ? { options: planned.options } : {}),
          permissionMode: landedMode,
          contextOperationId: randomUUID()
        },
    pendingHandoff,
    now: host.now()
  }
  await store.switchLiveSegment(sessionId, plan)
  const undo: SwitchUndo = {
    sessionId,
    fromAgent: live.provider,
    toAgent: params.agent,
    fromSegmentId,
    toSegmentId,
    resume: planned.resume,
    identity,
    previousPendingHandoff: owed
  }
  const body: AgentJournalSwitchItem = {
    kind: 'switch',
    fromAgent: live.provider,
    toAgent: params.agent,
    fromSegmentId,
    toSegmentId,
    resumed: planned.resume !== null,
    permission: landedMode === currentMode ? null : { from: currentMode, to: landedMode },
    handoff: planned.fallback
      ? { state: 'fresh-fallback', reason: planned.fallback }
      : { state: 'pending' },
    origin: 'switch'
  }
  try {
    await session.journal.appendItem(identity, body, {
      fence: structuredAgentSessionConversationFence(store, sessionId),
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    })
    await reopenUnderLiveAgent(host, sessionId, true)
  } catch (error) {
    return done(await undoSwitch(host, undo, null, messageOf(error)))
  }
  host.publishStatus(sessionId)
  const result = {
    status: 'switched' as const,
    segmentId: toSegmentId,
    resumed: planned.resume !== null,
    permission: body.permission,
    switchItemId
  }
  return queuedTarget
    ? done(result)
    : {
        kind: 'starting',
        claim: host.claimAgent(sessionId),
        result,
        undo,
        row: body
      }
}

function distinctPrompts(
  prompts: readonly AgentSessionCarriedPrompt[]
): AgentSessionCarriedPrompt[] {
  const seen = new Set<string>()
  return prompts.filter((prompt) => {
    const key = JSON.stringify([prompt.kind, prompt.fromAgent, prompt.text])
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

/** The next unused switch row number: rows are numbered in the order written. */
export function nextSwitchOrdinal(journal: AgentSessionJournal): number {
  let ordinal = journal.snapshot().items.filter((item) => item.body.kind === 'switch').length + 1
  while (journal.itemBody(agentJournalItemKey(switchItemIdentity(ordinal))) !== null) {
    ordinal += 1
  }
  return ordinal
}

/** Whether a stop of the chat's agent cuts its turn or what it left running in the background. */
export function stopCutsWork(
  { deps: { store }, sessions, readChildWork, childWorkOpen }: HarnessSwitchHost,
  sessionId: string
): boolean {
  const work = hostStructuredAgentSessionCurrentWork({ store, sessions }, sessionId)
  return (
    work?.working() === true ||
    backgroundSummaries(readChildWork(sessionId), childWorkOpen(sessionId)).length > 0
  )
}

function backgroundSummaries(
  children: readonly AgentChildWorkView[] | undefined,
  unlistedOpen: boolean
): AgentSessionSwitchBackgroundSummary[] {
  const listed = (children ?? [])
    .filter((child) => child.membership === 'live' && isLiveChildWork(child))
    .map((child): AgentSessionSwitchBackgroundSummary => ({
      kind: child.kind === 'agent' ? 'subagent' : child.kind === 'command' ? 'shell' : 'task',
      label: child.name ?? child.description ?? child.kind
    }))
  return listed.length === 0 && unlistedOpen ? [{ kind: 'task', label: 'Background work' }] : listed
}
