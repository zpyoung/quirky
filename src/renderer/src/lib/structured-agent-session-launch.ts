import { useAppStore } from '@/store'
import { reserveStructuredLaunchSlot } from './structured-agent-session-launch-surface'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import type { ExecutionHostId } from '../../../shared/execution-host'
import {
  abandonStructuredAgentSessionLaunchIntent,
  createStructuredAgentSessionLaunchIntent,
  createStructuredLaunchCreateGate,
  restoreStructuredAgentSessionLaunchIntent,
  retryStructuredAgentSessionLaunchIntent,
  StructuredAgentSessionOwnerUnresolvedError,
  type StructuredAgentSessionLaunchIntent
} from '@/lib/launch-structured-agent-session'
import {
  discardStructuredAgentSessionChatSends,
  stageStructuredLaunchPrompt
} from '@/lib/structured-agent-session-launch-prompt'
import {
  launchAndReconcile,
  reconcileUnknownLaunch,
  type StructuredAgentLaunchReceipt
} from '@/lib/structured-agent-session-launch-recovery'
import type { StructuredPromptDeliveryResult } from '@/lib/structured-agent-session-launch-prompt'
import {
  addStructuredLaunchCaller,
  createStructuredLaunchCallerGroup,
  releaseStructuredLaunchCallerAfterUnknownOutcome,
  type StructuredAgentLaunchOptions,
  type StructuredLaunchCaller
} from '@/lib/structured-agent-session-launch-callers'
import * as launchDraft from './structured-agent-session-launch-draft'
import {
  getPersistedStructuredAgentLaunchRecord,
  getStructuredAgentSessionLaunchLifecycle,
  getStructuredLaunchStateBySessionId,
  markStructuredAgentSessionLaunchCancelled,
  notifyStructuredLaunchListeners,
  setStructuredLaunchState,
  structuredLaunchIdentity,
  type StructuredLaunchState
} from './structured-agent-session-launch-registry'
import { restorePersistedStructuredLaunchState } from './structured-agent-session-launch-reload'
import { getJoinableStructuredLaunchState } from './structured-agent-session-launch-holders'
import {
  prepareStructuredLaunchCreateMessage,
  publishStructuredLaunchCreateOptions
} from './structured-agent-session-launch-create-message'
import {
  maybeCleanupLaunchState,
  trackLaunchSettlement
} from './structured-agent-session-launch-outcome-tracking'
import {
  trackStructuredLaunchPromptOutcome,
  trackStructuredLaunchConfirmationDeadline
} from './structured-agent-session-launch-prompt-outcome'
import { repeatedStructuredLaunchAttempt } from './structured-agent-session-launch-request'
import {
  initialStructuredLaunchSelection,
  restoredStructuredLaunchSelection
} from './structured-agent-session-launch-options'
import { releaseStructuredLaunchSource } from './structured-agent-session-launch-source-handoff'
import { writeStructuredAgentLaunchDraftPicks } from './structured-agent-session-launch-persistence'
import { takeStructuredLaunchPicksForRequest } from './structured-agent-session-launch-registry-request-picks'

export type { StructuredAgentLaunchOptions, StructuredAgentLaunchReceipt }
export {
  getStructuredAgentSessionLaunchLifecycle,
  getStructuredAgentSessionLaunchResumes,
  hasStructuredAgentSessionLaunchCancellationTombstone,
  markStructuredAgentSessionLaunchCancelled,
  retireStructuredAgentSessionLaunchCancellationTombstone,
  shouldRetainStructuredAgentSessionLaunchTab,
  subscribeStructuredAgentLaunchStatus,
  useStructuredAgentSessionLaunchFailure,
  useStructuredAgentSessionLaunchLifecycle,
  type StructuredAgentLaunchStatus,
  type StructuredAgentSessionLaunchLifecycle
} from './structured-agent-session-launch-registry'
export * from './structured-agent-session-launch-status'
export { useStructuredAgentSessionLaunchSelection } from './structured-agent-session-launch-options'

type StructuredLaunchStateResult = {
  state: StructuredLaunchState
  caller: StructuredLaunchCaller
  joined: boolean
}

export type StructuredAgentLaunchResult = {
  joined: boolean
  sessionId: string
  executionHostId: ExecutionHostId
  launchResult: Promise<StructuredAgentLaunchReceipt>
  promptDeliveryResult?: Promise<StructuredPromptDeliveryResult>
  isVisibilityUnknown: () => boolean
  releaseCallerAfterUnknownOutcome: () => boolean
}

/** What the launch sends: a draft goes to the composer seed instead. */
function launchPromptText(options: StructuredAgentLaunchOptions): string {
  return options.promptDelivery === 'draft' ? '' : (options.prompt?.trim() ?? '')
}

function joinLaunchDelivery(
  options: StructuredAgentLaunchOptions,
  established: StructuredAgentLaunchOptions['promptDelivery']
): StructuredAgentLaunchOptions {
  // Why: the first caller's mode wins, but with none established an absent mode reads as submit —
  // that would send a joiner's draft it never consented to send.
  const mode = established ?? options.promptDelivery
  const { promptDelivery: _joinerMode, ...rest } = options
  return mode ? { ...rest, promptDelivery: mode } : rest
}

/** Every sender waits on the launch promise, so picks held during launch reach the host first. */
function publishWithHeldOptions(
  state: StructuredLaunchState,
  created: Promise<StructuredAgentLaunchReceipt>
): Promise<StructuredAgentLaunchReceipt> {
  state.intent.prepareCreate = () => prepareStructuredLaunchCreateMessage(state)
  return created.then((receipt) => publishStructuredLaunchCreateOptions(state, receipt))
}

/** Each attempt's probe names the seed the paired server's create will use; the picker shows it. */
function adoptPairedHostSeed(
  state: StructuredLaunchState,
  seedOptions: StructuredLaunchState['selection']['seed']
): void {
  const { seedPending, ...selection } = state.selection
  if (!seedPending && JSON.stringify(seedOptions) === JSON.stringify(state.intent.seedOptions)) {
    return
  }
  if (seedOptions) {
    state.intent.seedOptions = seedOptions
  } else {
    delete state.intent.seedOptions
  }
  state.selection = { ...selection, seed: seedOptions }
  notifyStructuredLaunchListeners()
}

function resetStructuredLaunchCallers(state: StructuredLaunchState): void {
  state.callers = createStructuredLaunchCallerGroup({ kind: 'retry' })
  state.callers.onSettled = () => maybeCleanupLaunchState(state)
}

function restartStructuredLaunchState(state: StructuredLaunchState): void {
  const wasVisibilityUnknown = state.visibilityUnknown
  if (!wasVisibilityUnknown) {
    const { surfaceAddress, createGate } = state.intent
    state.intent = retryStructuredAgentSessionLaunchIntent(state.intent)
    state.intent.surfaceAddress = surfaceAddress
    // a draft that failed before its first send is still a draft when retried
    if (createGate) {
      state.intent.createGate = createGate
    }
  }
  resetStructuredLaunchCallers(state)
  delete state.failure
  state.callers.outcome = 'pending'
  // A new create seeds from the settings of now (a paired server's arrive with its probe); picks
  // held through the failure still apply.
  state.selection = {
    ...initialStructuredLaunchSelection(state.intent),
    held: state.selection.held
  }
  state.onHostSeed = (seedOptions) => adoptPairedHostSeed(state, seedOptions)
  state.promise = publishWithHeldOptions(
    state,
    wasVisibilityUnknown ? reconcileUnknownLaunch(state) : launchAndReconcile(state)
  )
  trackLaunchSettlement(state, state.promise)
  trackStructuredLaunchConfirmationDeadline(state, state.promise)
  notifyStructuredLaunchListeners()
}

function promptOwner(options: StructuredAgentLaunchOptions): { callerKeepsText?: true } {
  return options.promptKeptByCaller ? { callerKeepsText: true } : {}
}

function joinStructuredLaunchState(
  existing: StructuredLaunchState,
  options: StructuredAgentLaunchOptions
): StructuredLaunchStateResult | undefined {
  // A re-delivery of the same action shares the text it staged, so it is sent once.
  const repeat = repeatedStructuredLaunchAttempt(existing.callers.attempt, options.requestId)
  const retrying = existing.visibilityUnknown
  const joined = joinLaunchDelivery(options, existing.promptDelivery)
  // Why: an unconfirmed launch keeps its draft or staged text, so a recheck must not stage it twice.
  const text = retrying || repeat ? '' : launchPromptText(joined)
  const stagedPrompt = text
    ? stageStructuredLaunchPrompt(existing.intent.sessionId, text, promptOwner(options))
    : (repeat?.stagedPrompt ?? null)
  if (retrying) {
    restartStructuredLaunchState(existing)
  } else if (!options.resumeFrom?.cliSource) {
    releaseStructuredLaunchSource(existing)
  }
  if (!retrying && !repeat) {
    existing.seededDraft = launchDraft.seedStructuredAgentLaunchDraft(
      existing.intent,
      joined,
      existing.seededDraft
    )
  }
  // A re-delivery waits on the text its action staged, if any, and never stages its own.
  const { prompt: _retryPrompt, ...joinedWithoutPrompt } = joined
  const callerOptions = retrying || (repeat && !repeat.stagedPrompt) ? joinedWithoutPrompt : joined
  const caller = addStructuredLaunchCaller({
    group: existing.callers,
    launchResult: existing.promise,
    target: existing.intent.target,
    options: callerOptions,
    stagedPrompt
  })
  trackStructuredLaunchPromptOutcome(existing, caller)
  return { state: existing, caller, joined: true }
}

function structuredAgentLaunchState(
  worktreeId: string,
  agent: StructuredAgentId,
  options: StructuredAgentLaunchOptions
): StructuredLaunchStateResult {
  const identity = structuredLaunchIdentity(worktreeId, agent, options.resumeFrom)
  const existing = getJoinableStructuredLaunchState(identity, options.requestId)
  const joined = existing && joinStructuredLaunchState(existing, options)
  if (joined) {
    return joined
  }

  const intent = createStructuredAgentSessionLaunchIntent(
    worktreeId,
    agent,
    options.executionHostId,
    options.resumeFrom,
    options.hostSeedOptions,
    options.activate
  )
  if (options.draft) {
    intent.createGate = createStructuredLaunchCreateGate()
  }
  intent.beforeCreate = options.beforeCreate
  intent.surfaceAddress = options.surfaceAddress
  const text = launchPromptText(options)
  const stagedPrompt = text
    ? stageStructuredLaunchPrompt(intent.sessionId, text, promptOwner(options))
    : null
  const seededDraft = launchDraft.seedStructuredAgentLaunchDraft(intent, options)
  const callers = createStructuredLaunchCallerGroup({
    kind: 'first',
    requestId: options.requestId,
    stagedPrompt
  })
  const state: StructuredLaunchState = {
    identity,
    intent,
    promptDelivery: options.promptDelivery,
    seededDraft,
    promise: Promise.resolve({ sessionId: '', fence: 0 }),
    visibilityUnknown: false,
    cancelled: false,
    onVisibilityChanged: notifyStructuredLaunchListeners,
    callers,
    selection: {
      ...initialStructuredLaunchSelection(intent),
      held: takeStructuredLaunchPicksForRequest(options.requestId)
    }
  }
  state.onHostSeed = (seedOptions) => adoptPairedHostSeed(state, seedOptions)
  callers.onSettled = () => maybeCleanupLaunchState(state)
  setStructuredLaunchState(state)
  reserveStructuredLaunchSlot(state.intent)
  state.promise = publishWithHeldOptions(state, launchAndReconcile(state))
  const caller = addStructuredLaunchCaller({
    group: state.callers,
    launchResult: state.promise,
    target: state.intent.target,
    options,
    stagedPrompt
  })
  trackStructuredLaunchPromptOutcome(state, caller)
  setStructuredLaunchState(state)
  if (Object.keys(state.selection.held).length > 0) {
    writeStructuredAgentLaunchDraftPicks(intent.sessionId, state.selection.held)
  }
  notifyStructuredLaunchListeners()
  trackLaunchSettlement(state, state.promise)
  return {
    state,
    caller,
    joined: false
  }
}

export function cancelStructuredAgentLaunch(worktreeId: string, sessionId: string): boolean {
  const state = getStructuredLaunchStateBySessionId(sessionId)
  if (!state) {
    return false
  }
  markStructuredAgentSessionLaunchCancelled(
    worktreeId,
    sessionId,
    state.intent.executionHostId,
    useAppStore.getState()
  )
  discardStructuredAgentSessionChatSends(state.intent.sessionId)
  if (state.seededDraft) {
    launchDraft.clearStructuredAgentLaunchDraft(state.intent.sessionId, state.seededDraft)
  }
  abandonStructuredAgentSessionLaunchIntent(state.intent)
  notifyStructuredLaunchListeners()
  return true
}

/**
 * The live launch of a draft chat. After a reload only its persisted record remains, so this
 * rebuilds the launch on the same session id, still waiting for its first send. Undefined when
 * the session is not a draft.
 */
export function restoreStructuredDraftLaunch(
  worktreeId: string,
  sessionId: string
): StructuredLaunchState | undefined {
  const live = getStructuredLaunchStateBySessionId(sessionId)
  if (live) {
    return live.intent.createGate ? live : undefined
  }
  const record = getPersistedStructuredAgentLaunchRecord(sessionId)
  if (!record?.draft) {
    return undefined
  }
  let intent: StructuredAgentSessionLaunchIntent
  try {
    intent = restoreStructuredAgentSessionLaunchIntent({
      worktreeId,
      executionHostId: record.executionHostId,
      sessionId,
      agent: record.agent,
      clientOperationId: record.clientOperationId,
      payloadFingerprint: record.payloadFingerprint,
      expectedRuntimeFence: record.expectedRuntimeFence,
      ...(record.seedOptions ? { seedOptions: record.seedOptions } : {}),
      draft: true
    })
  } catch (error) {
    if (error instanceof StructuredAgentSessionOwnerUnresolvedError) {
      return undefined
    }
    throw error
  }
  const callers = createStructuredLaunchCallerGroup({ kind: 'retry' })
  const state: StructuredLaunchState = {
    identity: structuredLaunchIdentity(worktreeId, record.agent),
    intent: record.surfaceAddress ? { ...intent, surfaceAddress: record.surfaceAddress } : intent,
    promptDelivery: undefined,
    promise: Promise.resolve({ sessionId: '', fence: 0 }),
    visibilityUnknown: false,
    cancelled: false,
    onVisibilityChanged: notifyStructuredLaunchListeners,
    callers,
    selection: restoredStructuredLaunchSelection(intent, record.heldOptions)
  }
  state.onHostSeed = (seedOptions) => adoptPairedHostSeed(state, seedOptions)
  callers.onSettled = () => maybeCleanupLaunchState(state)
  setStructuredLaunchState(state)
  state.promise = publishWithHeldOptions(state, launchAndReconcile(state))
  trackLaunchSettlement(state, state.promise)
  notifyStructuredLaunchListeners()
  return state
}

export function startStructuredAgentLaunch(
  worktreeId: string,
  agent: StructuredAgentId,
  options: StructuredAgentLaunchOptions
): StructuredAgentLaunchResult {
  const { state, caller, joined } = structuredAgentLaunchState(worktreeId, agent, options)
  return {
    joined,
    sessionId: state.intent.sessionId,
    executionHostId: state.intent.executionHostId,
    launchResult: state.promise,
    ...(caller.promptDeliveryResult ? { promptDeliveryResult: caller.promptDeliveryResult } : {}),
    isVisibilityUnknown: () => state.visibilityUnknown,
    releaseCallerAfterUnknownOutcome: () =>
      releaseStructuredLaunchCallerAfterUnknownOutcome(state.callers, caller)
  }
}

export function retryStructuredAgentSessionLaunch(worktreeId: string, sessionId: string): boolean {
  const state =
    getStructuredLaunchStateBySessionId(sessionId) ??
    restorePersistedStructuredLaunchState(worktreeId, sessionId)
  if (
    state?.intent.worktreeId !== worktreeId ||
    (!state.visibilityUnknown && state.callers.outcome !== 'failed')
  ) {
    return false
  }
  restartStructuredLaunchState(state)
  return true
}

/** A message sent to a chat whose start never published relaunches it. Shared by the chat's
 *  composer and by messages sent from elsewhere. */
export function relaunchFailedStructuredAgentSessionForMessage(
  worktreeId: string,
  sessionId: string
): void {
  if (getStructuredAgentSessionLaunchLifecycle(worktreeId, sessionId) === 'failed') {
    retryStructuredAgentSessionLaunch(worktreeId, sessionId)
  }
}
