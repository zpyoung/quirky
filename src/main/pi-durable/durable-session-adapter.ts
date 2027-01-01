import { dirname } from 'node:path'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  withProviderDiagnostic,
  type SubmissionRejectionFact
} from '../../shared/agent-session-failure'
import type { AgentSessionProviderHandleLink } from '../../shared/agent-session-provider-handle'
import { agentSessionFailureWords } from '../../shared/agent-session-failure-words'
import {
  AgentSessionAcquisitionExitProvenError,
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionAcquisitionRefusal,
  AgentSessionAcquisitionRootExitObservedError,
  AgentSessionPreSpawnError,
  isAgentSessionPreSpawnError,
  type AgentSessionAcquisition,
  type StructuredAgentSessionAcquireInput,
  type StructuredAgentSessionAdapter
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { AgentSessionOptionRejectedError } from '../native-chat/agent-session-wire/structured-agent-session-option-error'
import { requireLegacyAgentSessionAccountHome } from '../../shared/agent-session-account-home'
import { ProviderAcquisitionStarts } from '../provider-process/provider-acquisition-starts'
import { providerSpawnedProcessIdentity } from '../provider-process/provider-spawned-process-identity'
import { supportsSupervisedProviderChildLocation } from '../provider-process/supervised-provider-child-location'
import type { StructuredAgentLaunchResolver } from '../runtime/structured-agent-launch-composition'
import type { StructuredAgentRuntimeAdapter } from '../runtime/structured-agent-runtime-registration-types'
import type { PiDurableApprovedModel } from './durable-model-approvals'
import { PRACTICE_MODEL_ID } from './durable-model-access'
import type { PiDurableModelOutcome } from './durable-model-outcome'
import { piDurablePersonMessages } from './durable-person-messages'
import { PiDurableSession, type PiDurableSessionDeps } from './durable-session'
import { piDurableOwnerEnvironment, piDurableRefusal } from './durable-session-owner'
import {
  createPiDurableSessionFolder,
  isPiDurableSessionSaved,
  piDurableSessionStorage,
  type PiDurableSessionStorage
} from './durable-session-storage'
import type { PiDurableWakeChat, PiDurableWakeSchedule } from './durable-wake-schedule'
import { provePiDurableWorkerExited } from './durable-worker-exit'
import {
  piDurableSavedConversation,
  readPiDurableReceipts,
  type PiDurableResolvedLaunch
} from './durable-worker-launch'

export type PiDurableSessionAdapterDeps = Omit<
  PiDurableSessionDeps,
  'onAtRest' | 'onCannotGoOn'
> & {
  resolveLaunch: StructuredAgentLaunchResolver<PiDurableResolvedLaunch>
  /** The conversation the chat is on; null until its first worker opens. */
  readConversation: (sessionId: string) => AgentSessionProviderHandleLink | null
  /** The fence this host last took the chat's lease under. */
  readFence: (sessionId: string) => number
  /** Goes on with saved work by itself; absent where nothing should start without a person. */
  createWakeSchedule?: (running: {
    isRunning: (sessionId: string) => boolean
  }) => PiDurableWakeSchedule
  /** Tells the person why the chat cannot go on: a failed start's own row names no reason. */
  explain: (sessionId: string, fence: number, why: string) => void
  /** Whether the chat may go on with nobody there; throws when the spending record can't say. */
  mayGoOnUnattended: (sessionId: string) => boolean
  /** The queued cards a message was made from; none for one sent directly. */
  queuedCards: (sessionId: string, clientMessageId: string) => Promise<readonly string[]>
  readProcessStartTime?: (pid: number) => Promise<number | null>
}

/** An approved model and the effort it runs at, as this host resolved them. */
export type PiDurableModelChoice = {
  id: string
  approved: PiDurableApprovedModel
  effort: string | null
}

export type PiDurableDispatch = {
  clientMessageId: string
  /** Null for the practice model. */
  choice: PiDurableModelChoice | null
  isPersons: boolean
  text: string
  requestedAt: number
  beforeWrite?: () => Promise<void>
}

/**
 * Drives the plugin's worker beside Pi's own adapter and the ACP one, sharing neither's protocol.
 * It has no `rewind` and no `copyConversation`, so for either the host starts a new conversation
 * from the visible messages, which the chat then says.
 */
export class PiDurableSessionAdapter implements StructuredAgentRuntimeAdapter {
  private readonly sessions = new Map<string, PiDurableSession>()
  private readonly acquiring = new Set<string>()
  private readonly starts = new ProviderAcquisitionStarts<PiDurableSession['connection']>()
  private readonly retiring = new Set<Promise<void>>()
  private readonly wakes: PiDurableWakeSchedule | null
  private readonly stopHearingAnswers: (() => void) | undefined

  constructor(private readonly deps: PiDurableSessionAdapterDeps) {
    this.wakes =
      deps.createWakeSchedule?.({
        isRunning: (id) => this.acquiring.has(id) || this.isWorking(id)
      }) ?? null
    this.stopHearingAnswers = deps.tools?.ownerApprovals?.onAnswer(() => {
      this.sessions.forEach((session) => session.sessionTools?.approvals.poll())
      this.wakes?.look()
    })
  }

  supportsLocation = supportsSupervisedProviderChildLocation
  supportsCreate: NonNullable<StructuredAgentSessionAdapter['supportsCreate']> = (
    location,
    agent
  ) => agent === this.deps.profile.agent && this.supportsLocation(location)

  async acquire(input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition> {
    const id = input.identity.sessionId
    if (this.acquiring.has(id)) {
      throw new AgentSessionPreSpawnError(new Error(`${this.name} session is already starting`))
    }
    this.acquiring.add(id)
    const attempt = this.starts.begin(input.signal)
    try {
      await this.releasePrevious(id)
      const session = await this.spawn(input, attempt)
      try {
        const { connection } = session
        const spawned = providerSpawnedProcessIdentity(
          input,
          this.name,
          this.deps.readProcessStartTime
        )
        if (connection.pid !== undefined) {
          await spawned.onSpawned(connection.pid)
        }
        const process = await spawned.read(connection.pid)
        if (connection.closed || attempt.signal.aborted) {
          throw new Error(`${this.name} exited while starting`)
        }
        return { process, acquisitionGeneration: session.generation }
      } catch (error) {
        throw await this.abandonStart(id, session, error)
      }
    } finally {
      this.starts.end(attempt)
      this.acquiring.delete(id)
    }
  }

  open: StructuredAgentSessionAdapter['open'] = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (
      session?.input.fence !== input.fence ||
      session.generation !== input.acquisitionGeneration ||
      session.connection.rootVerdict === 'exited'
    ) {
      throw new Error(`${this.name} child changed before it opened`)
    }
    return session.open(input.signal)
  }

  dispatch: StructuredAgentSessionAdapter['dispatch'] = async (input) => {
    const dead = this.sessions.get(input.sessionId)
    if (dead?.input.fence === input.fence && dead.openedLink && dead.connection.closed) {
      await dead.exitSeen()
      // Nothing was written, so the message is not in doubt.
      return this.rejected(agentSessionFailureFact('providerExited'))
    }
    const session = this.live(input.sessionId, input.fence)
    const { blocks } = input.body
    if (blocks.some(({ type }) => type === 'image-ref')) {
      return this.rejected(
        agentSessionFailureFact('attachmentInvalid', { attachment: { reason: 'unsupportedType' } })
      )
    }
    const text = blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
    if (!text.trim()) {
      return this.rejected(agentSessionFailureFact('emptyMessage'))
    }
    const chosen = this.choose(input.executionOptions)
    if ('outcome' in chosen) {
      return this.rejected(this.modelRefusal(chosen.outcome))
    }
    const queuedCards = await this.deps.queuedCards(input.sessionId, input.clientMessageId)
    input.signal?.throwIfAborted()
    input.onInputPreparation?.()
    this.noteWakes(input.sessionId, session.launch.storage, (wakes, chat) => wakes.settled(chat))
    return session.submit({
      clientMessageId: input.clientMessageId,
      choice: chosen.choice,
      isPersons: piDurablePersonMessages.has(input.sessionId, input.clientMessageId, queuedCards),
      text,
      requestedAt: input.requestedAt ?? Date.now(),
      ...(input.beforeDispatch ? { beforeWrite: input.beforeDispatch } : {})
    })
  }

  cancelTurn: StructuredAgentSessionAdapter['cancelTurn'] = async (input) => {
    const session = this.live(input.sessionId, input.fence)
    const turnId = input.resolveLiveTurnId ? input.resolveLiveTurnId() : session.lane.openTurnId
    const isOther = input.turnId !== undefined && input.turnId !== turnId
    if (isOther || (!turnId && session.heldSends.size === 0)) {
      return { cancelled: false }
    }
    await session.stop()
    return { cancelled: true, ...(turnId ? { turnId } : {}) }
  }

  routePromptCancel(): { kind: 'dismiss' } {
    return { kind: 'dismiss' }
  }
  dismissPrompt: NonNullable<StructuredAgentSessionAdapter['dismissPrompt']> = async (input) => {
    const session = this.live(input.sessionId, input.fence)
    if (
      session.sessionTools?.approvals &&
      (await session.sessionTools?.approvals.respond(input.itemId, null, input.commit))
    ) {
      return
    }
    await session.cards.respond(input.itemId, null, input.commit)
  }
  answerPrompt: StructuredAgentSessionAdapter['answerPrompt'] = async (input) => {
    const session = this.live(input.sessionId, input.fence)
    if (
      session.sessionTools?.approvals &&
      (await session.sessionTools?.approvals.respond(input.itemId, input.response, input.commit))
    ) {
      return
    }
    await session.cards.respond(input.itemId, input.response, input.commit)
  }
  /** Kept by the host and sent with the next message, so nothing changes under a running one. */
  setOption: StructuredAgentSessionAdapter['setOption'] = async ({ key, value }) => {
    const { models, profile } = this.deps
    const isKnown = key === 'model' || key === 'effort'
    if (!isKnown || !models.approvals.isConfigured(profile.agent)) {
      throw new AgentSessionOptionRejectedError(new Error(`${this.name} has no ${key} to choose`))
    }
    const chosen = key === 'model' ? this.choose({ model: value }) : null
    if (chosen && 'outcome' in chosen) {
      const { message } = chosen.outcome
      throw withProviderDiagnostic(
        new AgentSessionOptionRejectedError(new Error(message)),
        providerDiagnostic(message, 'person')
      )
    }
  }
  readOptions: NonNullable<StructuredAgentSessionAdapter['readOptions']> = async (input) => {
    const { choice } = this.live(input.sessionId, input.fence)
    const { models, profile } = this.deps
    return {
      models: models.approvals.isConfigured(profile.agent) ? models.options(profile.agent) : [],
      acceptsImages: false,
      current: {
        model: choice?.id ?? '',
        ...(choice?.effort ? { effort: choice.effort } : {})
      }
    }
  }

  /** Read before a new worker starts, so a message it does not hold was never saved. */
  providerHistoryWindow: NonNullable<StructuredAgentSessionAdapter['providerHistoryWindow']> =
    async ({ identity, accountHome }) => {
      const saved = piDurableSavedConversation(this.deps.readConversation(identity.sessionId))
      const home = requireLegacyAgentSessionAccountHome(accountHome)
      const storage = piDurableSessionStorage(home.path, identity.sessionId, saved)
      const { agent } = this.deps.profile
      const { sessionId } = identity
      const owner = { agent, sessionId, fence: this.deps.readFence(sessionId) }
      const receipts = isPiDurableSessionSaved(storage)
        ? await this.afterLastWorker(storage).then(() =>
            readPiDurableReceipts(
              this.deps.profile,
              storage,
              piDurableOwnerEnvironment(this.deps.host, storage, owner)
            )
          )
        : { receipts: [] }
      return {
        items: receipts.receipts.map(({ requestId, submission }) => ({
          providerItemId: submission,
          clientMessageId: requestId,
          payloadFingerprint: null
        })),
        // A database that is gone may have held anything.
        boundaryConsistent: saved === null || isPiDurableSessionSaved(storage),
        turnInFlight: false
      }
    }

  holdsDispatch(id: string): boolean {
    return (this.sessions.get(id)?.heldSends.size ?? 0) > 0
  }
  heldSends(id: string): ReadonlySet<string> | undefined {
    return this.sessions.get(id)?.heldSends
  }
  parkedChild(id: string): (() => Promise<void>) | null {
    const session = this.sessions.get(id)
    const isParked =
      this.wakes !== null &&
      session?.schedule?.state === 'waiting' &&
      session.heldSends.size === 0 &&
      !session.connection.closed &&
      this.isSureToGoOn(id)
    return session && isParked ? () => session.rest() : null
  }
  holdsLiveProviderProcess(id: string, generation: string): boolean {
    const session = this.sessions.get(id)
    return session?.generation === generation && !session.connection.closed
  }

  async closeSession(id: string, requested = true): Promise<boolean> {
    const result = await this.sessions.get(id)?.close(requested)
    if (result && result.root === 'exited' && result.tree !== 'exited') {
      throw new AgentSessionAcquisitionRootExitObservedError(
        new Error(`${this.name} root exit observed`)
      )
    }
    return !result || result.root === 'exited'
  }
  releaseAcquisition({ sessionId }: { sessionId: string }): Promise<boolean> {
    return this.closeSession(sessionId)
  }
  hasOwnedAcquisition(id: string): boolean {
    return this.sessions.has(id)
  }
  forceCloseSession(id: string): Promise<boolean> {
    this.sessions.get(id)?.fail(new Error(`${this.name} event sink failed`))
    return this.closeSession(id, false)
  }
  disposeSession(id: string): Promise<boolean> {
    return this.closeSession(id)
  }
  acknowledgeSessionRelease(id: string): void {
    const session = this.sessions.get(id)
    if (session?.connection.rootVerdict !== 'exited') {
      return
    }
    this.sessions.delete(id)
    const retirement = session.retire()
    this.retiring.add(retirement)
    void retirement.finally(() => this.retiring.delete(retirement))
  }
  async closeAll(): Promise<void> {
    this.stopHearingAnswers?.()
    this.wakes?.dispose()
    await Promise.all([...this.sessions.keys()].map((id) => this.closeSession(id)))
  }
  async drainObservedExits(): Promise<void> {
    const exited = [...this.sessions.values()].filter(
      ({ connection }) => connection.rootVerdict === 'exited'
    )
    await Promise.all([...this.retiring, ...exited.map((session) => session.whenExited())])
  }

  /** A worker that rests says that it goes on by itself, which nobody can promise unread. */
  private isSureToGoOn(id: string): boolean {
    try {
      return this.deps.mayGoOnUnattended(id)
    } catch {
      return false
    }
  }

  private isWorking(id: string): boolean {
    const session = this.sessions.get(id)
    return session !== undefined && session.connection.rootVerdict !== 'exited'
  }

  private async releasePrevious(id: string): Promise<void> {
    if (!(await this.starts.stopFailed(id))) {
      throw new AgentSessionAcquisitionExitUnprovenError(
        new Error(`Previous ${this.name} start has not exited`)
      )
    }
    this.acknowledgeSessionRelease(id)
    if (this.sessions.has(id)) {
      throw new AgentSessionPreSpawnError(new Error(`${this.name} session already owns a child`))
    }
  }

  /** Until the last worker is seen gone, nothing may read or open what it writes. */
  private async afterLastWorker(storage: PiDurableSessionStorage): Promise<void> {
    if (!(await provePiDurableWorkerExited(storage))) {
      throw piDurableRefusal(
        `The program that last ran this chat has not ended, so ${this.name} did not start another beside it. Try again in a moment, or restart this computer.`
      )
    }
  }

  /** Where the chat's conversation is saved; null before its first one opened. */
  private savedStorage({
    identity: { sessionId }
  }: StructuredAgentSessionAcquireInput): PiDurableWakeChat['storage'] | null {
    const saved = piDurableSavedConversation(this.deps.readConversation(sessionId))
    return saved ? { directory: dirname(saved) } : null
  }

  private cannotGoOn(
    { identity: { sessionId }, fence }: StructuredAgentSessionAcquireInput,
    storage: PiDurableWakeChat['storage'] | null,
    why: string
  ): void {
    this.deps.explain(sessionId, fence, why)
    if (storage) {
      this.noteWakes(sessionId, storage, (wakes, chat) => wakes.cannotGoOn(chat))
    }
  }

  private noteWakes(
    sessionId: string,
    storage: PiDurableWakeChat['storage'],
    note: (wakes: PiDurableWakeSchedule, chat: PiDurableWakeChat) => Promise<void>
  ): void {
    if (this.wakes) {
      note(this.wakes, { sessionId, storage }).catch((error: unknown) =>
        this.deps.logger.warn(`${this.name}: Saved work was not noted`, {
          scope: 'pi-durable-wakes',
          sessionId,
          error
        })
      )
    }
  }

  private async spawn(
    input: StructuredAgentSessionAcquireInput,
    attempt: ReturnType<ProviderAcquisitionStarts<PiDurableSession['connection']>['begin']>
  ): Promise<PiDurableSession> {
    try {
      const { identity, spawnToken } = input
      const launch = await waitForPromiseWithSignal(
        this.deps.resolveLaunch({ identity, spawnToken }),
        attempt.signal
      )
      createPiDurableSessionFolder(launch.storage)
      await waitForPromiseWithSignal(this.afterLastWorker(launch.storage), attempt.signal)
      return await launch.program.start(launch.program.path, () => {
        attempt.signal.throwIfAborted()
        const session = new PiDurableSession(input, launch, {
          ...this.deps,
          onAtRest: (one) =>
            this.noteWakes(identity.sessionId, one.launch.storage, (wakes, chat) =>
              wakes.settled(chat)
            ),
          onCannotGoOn: (one, why) => this.cannotGoOn(input, one.launch.storage, why)
        })
        this.sessions.set(identity.sessionId, session)
        this.starts.track(attempt, session.connection)
        void session.whenExited().then(() => this.wakes?.ended(identity.sessionId))
        return session
      })
    } catch (error) {
      if (error instanceof AgentSessionAcquisitionRefusal) {
        this.cannotGoOn(input, this.savedStorage(input), error.message)
      }
      throw isAgentSessionPreSpawnError(error) ? error : new AgentSessionPreSpawnError(error)
    }
  }

  /** What a start that failed after its spawn can still say about the process it made. */
  private async abandonStart(id: string, session: PiDurableSession, error: unknown) {
    const result = await session.close(false).catch(() => null)
    if (result?.root !== 'exited') {
      this.starts.retainFailed(id, session.connection)
      return new AgentSessionAcquisitionExitUnprovenError(error)
    }
    return session.connection.processless
      ? new AgentSessionAcquisitionExitProvenError(error)
      : new AgentSessionAcquisitionRootExitObservedError(error)
  }

  /** The model a message runs with: this host's own approval of exactly what was asked for. */
  private choose(
    options: { model?: string; effort?: string } | undefined
  ): { choice: PiDurableModelChoice | null } | { outcome: PiDurableModelOutcome } {
    const id = options?.model
    if (id === undefined || id === PRACTICE_MODEL_ID) {
      return { choice: null }
    }
    const { models, profile } = this.deps
    const resolved = models.approvals.resolve(profile.agent, id, options?.effort ?? null)
    return 'outcome' in resolved ? resolved : { choice: { id, ...resolved } }
  }

  private modelRefusal({ message }: PiDurableModelOutcome): SubmissionRejectionFact {
    return agentSessionFailureFact('providerRejected', {
      detail: providerDiagnostic(message, 'person')
    })
  }

  private rejected(
    fact: SubmissionRejectionFact
  ): Awaited<ReturnType<StructuredAgentSessionAdapter['dispatch']>> {
    return {
      state: 'rejected',
      ...agentSessionFailureWords(fact, { agentName: this.name, surface: 'rejection' })
    }
  }

  private get name(): string {
    return this.deps.profile.displayName
  }

  private live(id: string, fence: number): PiDurableSession {
    const session = this.sessions.get(id)
    if (session?.input.fence !== fence || session.connection.closed || !session.openedLink) {
      throw new Error(`${this.name} session is not live under this fence`)
    }
    return session
  }
}
