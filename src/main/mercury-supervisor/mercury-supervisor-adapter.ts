// Runs Avatar and Bot chats on Mercury through the structured-session host, so their turns, replies
// and prompts are rows of the same journal Quirky renders for every chat. Each chat is a session of
// its profile's Mercury owner; the owner is shared, so a chat's "child" here is its attachment to
// that session, and ending one never stops the owner.

import { randomUUID } from 'node:crypto'
import { agentSessionFailureFact, providerDiagnostic } from '../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session-failure-words'
import type { AgentSessionPromptResponse } from '../../shared/agent-session-question-answer'
import { MERCURY_SUPERVISOR_AGENT, mercuryBlockText } from '../../shared/mercury-profiles'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import type { MercuryChatUpdate } from '../mercury/mercury-chat-projection'
import { emptyMercuryPolicyGrant } from '../mercury/mercury-execution-policy'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { MercuryProfileRefusedError } from '../mercury/mercury-profile-service'
import { providerTimelineSink } from '../native-chat/agent-session-timeline/provider-timeline-plan'
import {
  AgentSessionPreSpawnError,
  AgentSessionPromptAnswerRejectedError,
  AgentSessionPromptUnavailableError,
  type AgentSessionAcquisition,
  type AgentSessionDispatchOutcome,
  type StructuredAgentSessionAcquireInput,
  type StructuredAgentSessionAdapter
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { providerSpawnedProcessIdentity } from '../provider-process/provider-spawned-process-identity'
import { supportsSupervisedProviderChildLocation } from '../provider-process/supervised-provider-child-location'
import type { StructuredAgentRuntimeAdapter } from '../runtime/structured-agent-runtime-registration-types'
import type { MercuryStoredAdmission } from '../mercury/mercury-session-store'
import { mercuryAdmissionProvablyUnsent } from '../mercury/mercury-chat-submissions'
import { mercurySubmissionIdFor } from './mercury-supervisor-receipts'
import { MercurySessionUnboundError } from './mercury-supervisor-sessions'
import {
  MercuryRowRevisions,
  mercuryPromptRequestKey,
  mercuryTimelineEvents,
  mercuryTurnOver
} from './mercury-supervisor-timeline'
import {
  mercurySessionLink,
  sameMercurySession,
  type MercurySupervisorAdapterDeps,
  type MercurySupervisorChat
} from './mercury-supervisor-adapter-contract'
import {
  openMercuryDispatchSpend,
  type MercuryDispatchRefusal
} from './mercury-supervisor-dispatch-spend'
import { mercuryRunText } from '../mercury/mercury-dispatch-origins'

const AGENT_NAME = 'Mercury'

export type {
  MercurySupervisorAdapterDeps,
  MercurySupervisorChat,
  MercurySupervisorProfiles,
  MercurySupervisorSessions
} from './mercury-supervisor-adapter-contract'

type Live = {
  input: StructuredAgentSessionAcquireInput
  generation: string
  slot: MercuryProfileSlot
  model: string
  chat: MercurySupervisorChat
  /** The owner's own id for this chat's Mercury session, which its provider handle names. */
  nativeId: string
  lane: JsonlRpcTimelineLane | null
  /** Updates that arrived before the journal was bound, or while a send is being admitted. */
  held: MercuryChatUpdate[]
  revisions: MercuryRowRevisions
  admitting: number
  stopViewing: () => void
  /** Each admitted turn's spend, closed when that turn ends. */
  windows: Map<string, () => void>
  closed: boolean
}

export class MercurySupervisorAdapter implements StructuredAgentRuntimeAdapter {
  private readonly sessions = new Map<string, Live>()

  constructor(private readonly deps: MercurySupervisorAdapterDeps) {}

  supportsLocation = supportsSupervisedProviderChildLocation
  supportsCreate: NonNullable<StructuredAgentSessionAdapter['supportsCreate']> = (
    location,
    agent
  ) => agent === this.deps.agent && this.supportsLocation(location)

  async acquire(input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition> {
    const id = input.identity.sessionId
    if (input.launch && !this.supportsLocation(input.launch.location)) {
      throw new AgentSessionPreSpawnError(
        new Error('Mercury chats run only on the computer that runs Avatar and Bots.')
      )
    }
    if (this.sessions.get(id)?.closed === false) {
      throw new AgentSessionPreSpawnError(new Error('This Mercury chat is already attached.'))
    }
    try {
      const session = this.deps.resolveSession(id)
      if (!session) {
        throw new MercurySessionUnboundError()
      }
      const profiles = this.deps.profiles()
      if (!profiles) {
        throw new AgentSessionPreSpawnError(new Error(mercuryBlockText('runtime-unavailable')), {
          reason: 'runtimeNotInstalled'
        })
      }
      const readiness = profiles.readiness(session.slot)
      if (readiness.state === 'blocked') {
        throw new AgentSessionPreSpawnError(new MercuryProfileRefusedError(readiness), {
          ...(readiness.reason === 'runtime-unavailable' ? { reason: 'runtimeNotInstalled' } : {}),
          ...(readiness.reason === 'credential-missing' ? { reason: 'notSignedIn' } : {})
        })
      }
      const client = await this.deps
        .sessions()
        .client(profiles.ref(session.slot), emptyMercuryPolicyGrant(session.slot.role))
      const chat = await client.chat(id, {
        title: session.title,
        cwd: input.launch?.launchDirectory ?? null
      })
      const pid = client.ownerPid
      if (pid === null) {
        throw new Error('The Mercury owner went away while the chat attached.')
      }
      const nativeId = chat.sessionId
      if (!nativeId) {
        throw new Error("Mercury didn't name the session this chat runs in.")
      }
      // a chat continues only the Mercury session it proved, never another profile's or a newer one
      const proved = input.identity.providerHandle
      if (proved && !sameMercurySession(proved, this.deps.agent, nativeId)) {
        throw new Error('This chat belongs to another Mercury session, so it was not reopened.')
      }
      const record = profiles.record(session.slot)
      const live: Live = {
        input,
        generation: randomUUID(),
        slot: session.slot,
        model: record.active?.model ?? record.model,
        chat,
        nativeId,
        lane: null,
        held: [],
        revisions: new MercuryRowRevisions(),
        admitting: 0,
        stopViewing: () => {},
        windows: new Map(),
        closed: false
      }
      live.stopViewing = chat.subscribe((updates) => this.receive(live, updates))
      const spawned = providerSpawnedProcessIdentity(
        input,
        AGENT_NAME,
        this.deps.readProcessStartTime
      )
      await spawned.onSpawned(pid)
      const process = await spawned.read(pid)
      this.sessions.set(id, live)
      return { process, acquisitionGeneration: live.generation }
    } catch (error) {
      throw error instanceof AgentSessionPreSpawnError
        ? error
        : new AgentSessionPreSpawnError(error)
    }
  }

  open: StructuredAgentSessionAdapter['open'] = async (input) => {
    const live = this.sessions.get(input.sessionId)
    if (!live || live.closed || live.generation !== input.acquisitionGeneration) {
      throw new Error('This Mercury chat changed before it opened.')
    }
    const sink = live.input.events && providerTimelineSink(live.input.events)
    if (!sink) {
      throw new Error('Mercury chats need the shared timeline sink.')
    }
    live.lane = new JsonlRpcTimelineLane({
      sink,
      sessionId: input.sessionId,
      agent: this.deps.agent,
      generation: live.generation,
      namespace: input.sessionId,
      pauseReading: () => {},
      resumeReading: () => {},
      onInputAccepted: () => {},
      onFailed: (reason) =>
        this.deps.logger.warn('a Mercury chat timeline failed', {
          scope: 'mercury-supervisor',
          sessionId: input.sessionId,
          reason
        })
    })
    // rows the chat made before anything was bound; a row also held during a send is sent once
    const earlier = live.chat
      .rows()
      .filter(({ body }) => body.kind !== 'turn')
      .map((item): MercuryChatUpdate => ({ kind: 'item', item }))
    this.apply(live, [...earlier, ...live.held.splice(0)])
    return {
      link: mercurySessionLink({
        agent: this.deps.agent,
        nativeId: live.nativeId,
        fence: input.fence,
        resumed: live.input.identity.providerHandle !== null,
        observedAt: this.now()
      }),
      reportedOptions: { model: live.model }
    }
  }

  /** A message Mercury won't run: the chat shows `reason`, the log only the stable `cause`. */
  private refuse(
    sessionId: string,
    reason: string,
    cause: MercuryDispatchRefusal
  ): AgentSessionDispatchOutcome {
    this.deps.logger.warn('a Mercury chat message was not run', {
      scope: 'mercury-supervisor',
      sessionId,
      cause
    })
    return rejected(reason)
  }

  dispatch: StructuredAgentSessionAdapter['dispatch'] = async (input) => {
    const live = this.live(input.sessionId)
    const text = mercuryRunText(input.body)
    if (text === null) {
      return this.refuse(input.sessionId, 'Mercury chats take text only.', 'not-text')
    }
    const profiles = this.deps.profiles()
    if (!profiles) {
      return this.refuse(
        input.sessionId,
        mercuryBlockText('runtime-unavailable'),
        'runtime-unavailable'
      )
    }
    const submissionId = mercurySubmissionIdFor(input.clientMessageId)
    if (this.heldElsewhere(live, submissionId)) {
      return this.refuse(
        input.sessionId,
        'That message already went to another chat on this profile.',
        'held-elsewhere'
      )
    }
    const opened = await openMercuryDispatchSpend(
      profiles,
      live.slot,
      input.sessionId,
      input.clientMessageId,
      input.body
    )
    if (!opened.ok) {
      return this.refuse(input.sessionId, opened.reason, opened.cause)
    }
    const { spend, release } = opened
    const closeWindow = (): void => spend.close()
    try {
      await input.beforeDispatch?.()
    } catch (error) {
      closeWindow()
      release()
      throw error
    }
    if (opened.origin.kind === 'owner') {
      await this.resolveUnknownTurns(live)
    }
    // the owner may call a tool before its receipt reaches Quirky, so the bridge waits for it
    const submitted = this.deps.toolTurns?.submitting(input.sessionId)
    live.admitting += 1
    try {
      const outcome = await live.chat.submit(text, { submissionId, spend })
      if (outcome.state === 'rejected') {
        closeWindow()
        release()
        return this.refuse(input.sessionId, outcome.reason, 'owner-rejected')
      }
      if (outcome.state === 'unconfirmed') {
        // the owner may still run what it was sent, so its window stays open until the chat closes
        live.windows.set(`unconfirmed:${input.clientMessageId}`, closeWindow)
        return { state: 'unknown', reason: 'Mercury did not confirm it took this message.' }
      }
      const turn = outcome.receipt.admissionId
      live.windows.set(turn, closeWindow)
      this.deps.toolTurns?.admit(input.sessionId, turn, opened.origin)
      live.lane?.apply([
        {
          type: 'input.accepted',
          clientMessageId: input.clientMessageId,
          requestedAt: input.requestedAt ?? this.now(),
          join: { turn }
        }
      ])
      return {
        state: 'accepted',
        providerIdentity: { provider: 'quirky', clientMessageId: input.clientMessageId }
      }
    } catch (error) {
      // the mark stays taken: Mercury may have run what it was sent, so it is never sent twice
      closeWindow()
      return this.refuse(
        input.sessionId,
        error instanceof Error ? error.message : String(error),
        'owner-failed'
      )
    } finally {
      submitted?.()
      live.admitting -= 1
      if (live.admitting === 0) {
        this.apply(live, live.held.splice(0))
      }
    }
  }

  /** Your next message settles the turns whose outcome Mercury lost, which refuse new work until
   *  then. Only a person can have checked their effects, so unattended work never does this. */
  private async resolveUnknownTurns(live: Live): Promise<void> {
    for (const { state, submissionId } of live.chat.admissions()) {
      if (state !== 'unknown') {
        continue
      }
      // one still unresolved makes the owner refuse the message itself
      await live.chat.resolveUnknown(submissionId).catch((error: unknown) =>
        this.deps.logger.warn('an unknown Mercury turn could not be resolved', {
          scope: 'mercury-supervisor',
          sessionId: live.input.identity.sessionId,
          error
        })
      )
    }
  }

  /** Whether another chat of the same profile holds this submission and might have run it. */
  private heldElsewhere(live: Live, submissionId: string): boolean {
    for (const other of this.sessions.values()) {
      if (other === live || other.closed || !sameSlot(other.slot, live.slot)) {
        continue
      }
      const held = other.chat.admissions().find((entry) => entry.submissionId === submissionId)
      if (held && !mercuryAdmissionProvablyUnsent(held)) {
        return true
      }
    }
    return false
  }

  /** Mercury's record of a chat's sends; it reads the profile's recorded sessions after they
   *  reconciled, and starts no chat. A fenced chat's own record never settles again, so it isn't
   *  read. Undefined when the profile can't be asked. */
  async admissions(sessionId: string): Promise<MercuryStoredAdmission[] | undefined> {
    const live = this.sessions.get(sessionId)
    if (live && !live.closed && !live.chat.isFenced) {
      return live.chat.admissions()
    }
    const session = this.deps.resolveSession(sessionId)
    const profiles = this.deps.profiles()
    if (!session || !profiles) {
      return undefined
    }
    const client = await this.deps
      .sessions()
      .client(profiles.ref(session.slot), emptyMercuryPolicyGrant(session.slot.role))
    return client.recordedAdmissions(sessionId)
  }

  cancelTurn: StructuredAgentSessionAdapter['cancelTurn'] = async (input) => {
    const live = this.live(input.sessionId)
    if (live.chat.isFenced) {
      return { cancelled: false, refusal: {} }
    }
    const turnId = input.resolveLiveTurnId
      ? input.resolveLiveTurnId()
      : (live.lane?.openTurnId ?? null)
    const active = live.chat
      .admissions()
      .filter((admission) => admission.state !== 'terminal' && admission.state !== 'unknown')
    if (active.length === 0) {
      return { cancelled: false }
    }
    await Promise.all(active.map((admission) => live.chat.cancel(admission.submissionId)))
    return { cancelled: true, ...(turnId ? { turnId } : {}) }
  }

  answerPrompt: StructuredAgentSessionAdapter['answerPrompt'] = async (input) => {
    const live = this.live(input.sessionId)
    const prompt = live.chat
      .openPrompts()
      .find((open) => live.lane?.isRequestRow(input.itemId, mercuryPromptRequestKey(open.promptId)))
    if (!prompt) {
      throw new AgentSessionPromptUnavailableError(input.itemId)
    }
    const response = input.response
    if (input.kind === 'approval') {
      if (response.kind !== 'option') {
        throw new AgentSessionPromptAnswerRejectedError('An approval takes one of its options.')
      }
      await input.commit()
      await live.chat.respondToApproval(
        prompt.promptId,
        response.optionId === 'once' ? 'once' : 'deny'
      )
      return
    }
    const answer = clarificationAnswer(prompt.choices, response)
    if (answer === null) {
      throw new AgentSessionPromptAnswerRejectedError('That answer is empty.')
    }
    await input.commit()
    await live.chat.answerClarification(prompt.promptId, answer)
  }

  /** The attached owner's model is readable, but selection belongs to the profile. */
  readOptions: StructuredAgentSessionAdapter['readOptions'] = async ({ sessionId }) => ({
    models: [],
    current: { model: this.live(sessionId).model }
  })

  setOption: StructuredAgentSessionAdapter['setOption'] = async () => {
    throw new Error("Change a Mercury profile's model in its settings.")
  }

  holdsLiveProviderProcess(sessionId: string, acquisitionGeneration: string): boolean {
    const live = this.sessions.get(sessionId)
    return live?.generation === acquisitionGeneration && !live.closed
  }

  /** Stopping the profile fences its chats for good; only a new acquisition opens another. */
  providerChildSuperseded(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.chat.isFenced === true
  }

  /** Every chat on a profile shares its owner, so ending one chat never signals that process. */
  providerProcessShared(agent: string): boolean {
    return agent === MERCURY_SUPERVISOR_AGENT
  }

  hasOwnedAcquisition(sessionId: string): boolean {
    return this.sessions.has(sessionId)
  }

  /** Whether a chat may still run: a closed attachment stays listed, so it alone doesn't count. */
  chatInUse(sessionId: string): boolean {
    return (
      this.deps.resolveSession(sessionId) !== null || this.sessions.get(sessionId)?.closed === false
    )
  }

  /** Detaches this chat only: the owner and every other chat on it keep running. */
  async closeSession(sessionId: string): Promise<boolean> {
    const live = this.sessions.get(sessionId)
    if (!live) {
      return true
    }
    live.closed = true
    this.deps.toolTurns?.endSession(sessionId)
    live.stopViewing()
    live.lane?.finalize()
    for (const close of live.windows.values()) {
      close()
    }
    live.windows.clear()
    await live.chat.flush().catch(() => {})
    return true
  }

  releaseAcquisition(input: { sessionId: string }): Promise<boolean> {
    return this.closeSession(input.sessionId)
  }

  forceCloseSession(sessionId: string): Promise<boolean> {
    return this.closeSession(sessionId)
  }

  disposeSession(sessionId: string): Promise<boolean> {
    return this.closeSession(sessionId)
  }

  acknowledgeSessionRelease(sessionId: string): void {
    if (this.sessions.get(sessionId)?.closed) {
      this.sessions.delete(sessionId)
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.closeSession(id)))
  }

  private receive(live: Live, updates: MercuryChatUpdate[]): void {
    if (live.closed) {
      return
    }
    if (!live.lane || live.admitting > 0) {
      live.held.push(...updates)
      return
    }
    this.apply(live, updates)
  }

  private apply(live: Live, received: MercuryChatUpdate[]): void {
    const updates = live.lane ? live.revisions.fresh(received) : []
    if (!live.lane || updates.length === 0) {
      return
    }
    const now = this.now()
    live.lane.apply(updates.flatMap((update) => mercuryTimelineEvents(update, now)))
    for (const update of updates) {
      const turn = mercuryTurnOver(update)
      if (turn !== null) {
        live.windows.get(turn)?.()
        live.windows.delete(turn)
        this.deps.toolTurns?.end(live.input.identity.sessionId, turn)
      }
    }
  }

  private live(sessionId: string): Live {
    const live = this.sessions.get(sessionId)
    if (!live || live.closed || !live.lane) {
      throw new Error('This Mercury chat is not attached.')
    }
    return live
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }
}

/** The text a clarification answer sends: the choice picked, else what was typed. */
function clarificationAnswer(
  choices: readonly string[],
  response: AgentSessionPromptResponse
): string | null {
  const answer = response.kind === 'answers' ? response.answers[0] : null
  const picked = response.kind === 'option' ? response.optionId : answer?.optionIds[0]
  const index = picked?.startsWith('choice-') ? Number(picked.slice('choice-'.length)) : Number.NaN
  const text = (Number.isInteger(index) ? choices[index] : undefined) ?? answer?.other?.trim()
  return text ? text : null
}

function sameSlot(a: MercuryProfileSlot, b: MercuryProfileSlot): boolean {
  return (
    a.quirkyProfileId === b.quirkyProfileId &&
    a.role === b.role &&
    (a.role === 'avatar' || (b.role === 'bot' && a.botId === b.botId))
  )
}

function rejected(reason: string): AgentSessionDispatchOutcome {
  return {
    state: 'rejected',
    ...agentSessionFailureWords(
      agentSessionFailureFact('providerRejected', { detail: providerDiagnostic(reason, 'person') }),
      { agentName: AGENT_NAME, surface: 'rejection' }
    )
  }
}
