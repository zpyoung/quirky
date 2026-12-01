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
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import {
  MAX_AGENT_SESSION_CARRIED_PROMPTS,
  type AgentSessionCarriedPrompt,
  type AgentSessionDormantSegment,
  type AgentSessionPendingHandoff
} from '../../../shared/agent-session-segment'
import {
  switchItemIdentity,
  type AgentJournalSwitchItem
} from '../../../shared/agent-session-switch-item'
import type {
  AgentSessionModelOption,
  AgentSessionWireRefusal
} from '../../../shared/agent-session-wire'
import { isLiveChildWork } from '../../../shared/agent-status-child-work-liveness'
import type { AgentChildWorkView } from '../../../shared/agent-status-child-work-view'
import type {
  AgentSessionSwitchBackgroundSummary,
  AgentSessionSwitchHarnessParams,
  AgentSessionSwitchHarnessResult
} from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import { assertAgentSessionOptionsAdmitted } from '../../runtime/agent-session-record-options'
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
  buildPendingHarnessHandoff,
  pendingHandoffPrompts,
  unapprovedPlanDraft
} from './harness-switch-handoff-delivery'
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
  open: (sessionId: string) => Promise<StructuredAgentSessionHostSession | null>
  /** Drops the open conversation; for a caller inside the session's serialize. */
  closeConversation: (sessionId: string) => Promise<boolean>
  stopAgent: (sessionId: string, ending: StructuredAgentSessionStopEnding) => Promise<void>
  reconcileLeases: (sessionId: string) => Promise<AgentSessionWireRefusal | null>
  readChildWork: (sessionId: string) => readonly AgentChildWorkView[] | undefined
  childWorkOpen: (sessionId: string) => boolean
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
type FallbackReason = 'not-resumable' | 'account-gone' | 'catch-up-too-large'

type Committed = { kind: 'done'; result: SwitchResult } | ({ kind: 'starting' } & StartingSwitch)

type PlannedTarget = {
  resume: AgentSessionDormantSegment | null
  accountHome: AgentSessionAccountHome
  options: Record<string, string> | undefined
  models: readonly AgentSessionModelOption[] | undefined
  fallback: FallbackReason | null
}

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
      const step = await commitSwitch(host, ports, params)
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

async function commitSwitch(
  host: HarnessSwitchHost,
  ports: HarnessSwitchPorts,
  params: AgentSessionSwitchHarnessParams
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
    (params.interrupt === 'none' && (turnRunning || background.length > 0)) ||
    (!params.carryPrompts && prompts.all.length > 0)
  ) {
    return done({
      status: 'busy',
      turnRunning,
      background,
      pendingPrompts: prompts.all
    })
  }
  const refusal = await restChat(
    host,
    session,
    sessionId,
    turnRunning || background.length > 0 || prompts.all.length > 0
  )
  if (refusal) {
    return done(refusal)
  }
  return swapSegments(host, ports, params, session, prompts, planDraft)
}

/** Settles what was queued and stops the agent with proof of its exit, leaving the lease released.
 *  A refusal when it could not. */
export async function restChat(
  host: HarnessSwitchHost,
  session: StructuredAgentSessionHostSession,
  sessionId: string,
  interrupting: boolean
): Promise<RefusedResult | null> {
  const { logger, adapter } = host.deps
  await holdClosedStructuredAgentSessionSends(host.deps, sessionId, session.journal, {
    mark: 'always'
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
  params: AgentSessionSwitchHarnessParams,
  session: StructuredAgentSessionHostSession,
  prompts: ReturnType<typeof pendingHandoffPrompts>,
  planDraft: string | null
): Promise<Committed> {
  const { sessionId } = params.envelope
  const { store } = host.deps
  const live = store.getRecord(sessionId)
  if (!live) {
    return done(refused('session-not-found'))
  }
  const items = session.journal.snapshot().items
  const planned = await planTarget(host, ports, live, params, items)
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
          chatModelSupportsAutoMode(planned.models ?? [], planned.options?.model)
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
  const plan: AgentSessionSegmentSwitchPlan = {
    outgoingSegmentId: fromSegmentId,
    endedAfterItemId: items.findLast((item) => isRootAgentJournalItem(item))?.itemId ?? null,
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
    await reopenUnderLiveAgent(host, sessionId)
  } catch (error) {
    return done(await undoSwitch(host, undo, null, messageOf(error)))
  }
  host.publishStatus(sessionId)
  return {
    kind: 'starting',
    claim: host.claimAgent(sessionId),
    result: {
      status: 'switched',
      segmentId: toSegmentId,
      resumed: planned.resume !== null,
      permission: body.permission,
      switchItemId
    },
    undo,
    row: body
  }
}

/** Where the target goes and what it runs with: the agent's last segment when it can resume and
 *  its catch-up fits, else a new one. */
async function planTarget(
  host: HarnessSwitchHost,
  ports: HarnessSwitchPorts,
  live: AgentSessionRecord,
  params: AgentSessionSwitchHarnessParams,
  items: readonly AgentJournalRenderItem[]
): Promise<PlannedTarget | { refusal: RefusedResult }> {
  const remembered = (live.dormantSegments ?? []).findLast(
    (segment) => segment.provider === params.agent
  )
  const models = await savedCatalogModels(host, params.agent)
  let fallback: FallbackReason | null = null
  let resume = remembered ?? null
  if (resume && resume.providerHandleChain.length === 0) {
    fallback = 'not-resumable'
  } else if (resume && !(await ports.accountHomeResolves(resume.accountHome))) {
    fallback = 'account-gone'
  } else if (resume) {
    const catchUp = buildPendingHarnessHandoff({
      items,
      pending: {
        switchItemId: '',
        kind: 'catch-up',
        sinceItemId: resume.endedAfterItemId,
        untilItemId: null,
        carriedPrompts: [],
        planDraft: null
      },
      agent: params.agent,
      model: params.options?.model ?? resume.options?.model,
      transcriptPath: ''
    })
    fallback = catchUp.trimmed ? 'catch-up-too-large' : null
  }
  if (fallback) {
    resume = null
  }
  let accountHome = resume?.accountHome
  if (!accountHome) {
    try {
      accountHome = await ports.resolveAccountHome(params.agent)
    } catch (error) {
      return {
        refusal: refused('agent-unavailable', messageOf(error))
      }
    }
  }
  const defaultModel = models?.find((model) => model.isDefault)
  const options = resume
    ? params.options
    : (params.options ??
      remembered?.options ??
      (defaultModel
        ? {
            model: defaultModel.id,
            ...(defaultModel.defaultEffort ? { effort: defaultModel.defaultEffort } : {})
          }
        : undefined))
  try {
    assertAgentSessionOptionsAdmitted(params.agent, models, options ?? resume?.options)
  } catch (error) {
    return { refusal: refused('unsupported', messageOf(error)) }
  }
  return { resume, accountHome, options: options ?? resume?.options, models, fallback }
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

export async function savedCatalogModels(
  host: HarnessSwitchHost,
  agent: StructuredAgentId
): Promise<readonly AgentSessionModelOption[] | undefined> {
  const listing = await host.deps.modelCatalog?.read({ agent, savedOnly: true }).catch(() => null)
  return listing && listing.origin !== 'unknown' ? listing.models : undefined
}
