import { randomUUID } from 'node:crypto'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import {
  AgentSessionPreSpawnError,
  AgentSessionAcquisitionRootExitObservedError,
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionAcquisitionExitProvenError,
  type AgentSessionAcquisition,
  type StructuredAgentSessionAcquireInput,
  type StructuredAgentSessionAdapter
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { ChatReports } from '../native-chat/agent-session-wire/structured-agent-session-view-publishing'
import { providerSpawnedProcessIdentity } from '../provider-process/provider-spawned-process-identity'
import { ProviderAcquisitionStarts } from '../provider-process/provider-acquisition-starts'
import type { ChatCheckPlan } from '../native-chat/check-plan/host-check-plan'
import type { ChatContext } from '../native-chat/chat-context/chat-context'
import { DELEGATION_CONTRACT } from '../../shared/harness-bridge/delegation-contract'
import { OWNERSHIP_CONTRACT } from '../../shared/harness-bridge/ownership-contract'
import {
  PINNED_CONTEXT_CONTRACT,
  PRESENT_CONTRACT
} from '../../shared/harness-bridge/harness-module-contracts'
import type { ChatOwnership } from '../native-chat/change-ownership/chat-ownership'
import type { ChatDelegation } from '../native-chat/delegation/chat-delegation'
import type { ChatKnowledge } from '../native-chat/project-knowledge/host-project-knowledge'
import type { HarnessCapabilitySources } from './harness-bridge/chat-capabilities'
import type { TrajectoryHistoryService } from '../trajectory-history/trajectory-history-service'
import type { HarnessBridgeRecords } from './harness-bridge/harness-bridge-records'
import { HarnessSession } from './harness-bridge/harness-session'
import { compactPiRpcSession } from './rpc-compaction'
import { buildPiRpcLaunch } from './rpc-launch'
import type { PiRpcResolvedLaunch } from './rpc-launch-resolution'
import { PiRpcSession, type PiRpcSessionDeps, type PiRpcConnection } from './rpc-session'
import { dispatchPiRpcMessage } from './rpc-message-dispatch'
import { applyPiRpcSessionOption } from './rpc-options'
import { supportsSupervisedProviderChildLocation } from '../provider-process/supervised-provider-child-location'

export type PiRpcSessionAdapterDeps = PiRpcSessionDeps & {
  resolveLaunch: (input: {
    identity: StructuredAgentSessionAcquireInput['identity']
    spawnToken: string
  }) => Promise<PiRpcResolvedLaunch>
  readProcessStartTime?: (pid: number) => Promise<number | null>
  /** Observe grant lifecycle; its unsubscribe, or null when no service is up yet. */
  onTrajectoryGrantChange?: (listener: (change: { project: string }) => void) => (() => void) | null
  /** What extension modules read and write; absent, no extension is loaded. */
  harness?: {
    records: HarnessBridgeRecords
    chatContext: ChatContext
    /** What a chat's changes still need checked. */
    checkPlan: (sessionId: string) => ChatCheckPlan | null
    /** What a chat's project has learned. */
    projectKnowledge: (sessionId: string) => ChatKnowledge | null
    /** What this host can let a chat read through its extension. */
    capabilities: HarnessCapabilitySources
    /** The reports of a chat, for the module that shows them; null while no host can. */
    reportViews: (sessionId: string) => ChatReports | null
    /** What a chat may hand to specialists; null while no host can. */
    delegation: (sessionId: string) => ChatDelegation | null
    /** The owners of what a chat changes; null while no host can tell. */
    changeOwnership: (sessionId: string) => ChatOwnership | null
    /** The person turned delegation off, for chats whose program is gone too. */
    delegationTurnedOff: (agent: string) => void
    /** Trajectory history for this chat's tools; absent, history reads unavailable. */
    trajectory?: { historyService: () => TrajectoryHistoryService | null }
  }
}

export class PiRpcSessionAdapter implements StructuredAgentSessionAdapter {
  private readonly sessions = new Map<string, PiRpcSession>()
  private readonly acquiring = new Set<string>()
  private readonly starts = new ProviderAcquisitionStarts<PiRpcConnection>()
  private readonly retiring = new Set<Promise<void>>()
  private readonly stopFollowing: (() => void) | undefined
  private readonly stopProgressWatch: (() => void) | undefined
  private stopGrantWatch: (() => void) | undefined
  private readonly watchTrajectoryGrants = (): void => {
    if (this.stopGrantWatch) {
      return
    }
    this.stopGrantWatch =
      this.deps.onTrajectoryGrantChange?.((change) => {
        for (const session of this.sessions.values()) {
          session.trajectoryPublisher.invalidateFor(change.project)
        }
      }) ?? undefined
  }
  constructor(private readonly deps: PiRpcSessionAdapterDeps) {
    const { profile, harness } = deps
    this.watchTrajectoryGrants()
    this.stopProgressWatch = deps.onProgressModeChanged?.(() => {
      for (const session of this.sessions.values()) {
        session.revokeTrajectoryObservation()
      }
    })
    this.stopFollowing = profile?.harnessExtension?.onChanged(() => {
      if (!profile.harnessExtension?.approved()?.modules.includes(DELEGATION_CONTRACT.id)) {
        harness?.delegationTurnedOff(profile.agent)
      }
    })
  }

  supportsLocation = supportsSupervisedProviderChildLocation
  supportsCreate: NonNullable<StructuredAgentSessionAdapter['supportsCreate']> = (
    location,
    agent
  ) => agent === (this.deps.profile?.agent ?? 'pi') && this.supportsLocation(location)

  async acquire(input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition> {
    const id = input.identity.sessionId
    const name = this.name
    if (this.acquiring.has(id)) {
      throw new AgentSessionPreSpawnError(new Error(`${name} session already owns a child`))
    }
    this.acquiring.add(id)
    const attempt = this.starts.begin(input.signal)
    let session: PiRpcSession | undefined
    let harness: HarnessSession | null = null
    try {
      if (attempt.signal.aborted) {
        throw new AgentSessionPreSpawnError(new Error(`${name} closed while starting`))
      }
      if (!(await this.starts.stopFailed(id))) {
        throw new AgentSessionAcquisitionExitUnprovenError(
          new Error(`Previous ${name} start has not exited`)
        )
      }
      const previous = this.sessions.get(id)
      if (previous?.connection.closed && previous.connection.rootVerdict === 'exited') {
        this.acknowledgeSessionRelease(id)
      } else if (previous) {
        throw new AgentSessionPreSpawnError(new Error(`${name} session already owns a child`))
      }
      let launch: PiRpcResolvedLaunch
      try {
        launch = await waitForPromiseWithSignal(
          this.deps.resolveLaunch({ identity: input.identity, spawnToken: input.spawnToken }),
          attempt.signal
        )
      } catch (error) {
        throw new AgentSessionPreSpawnError(error)
      }
      const generation = randomUUID()
      harness = await this.prepareHarness(input, generation, launch)
      const fresh = !launch.sessionFile && !launch.forkFile
      const spawn = (): PiRpcSession => {
        if (attempt.signal.aborted) {
          throw new AgentSessionPreSpawnError(new Error(`${name} closed while starting`))
        }
        // Built here so the extension's approval and code are checked with nothing awaited since.
        const { args, env } = harness?.launchAdditions() ?? { args: [], env: {} }
        const spec = buildPiRpcLaunch({
          ...launch,
          extraArgs: [...(launch.extraArgs ?? []), ...args],
          env: { ...launch.env, ...env }
        })
        session = new PiRpcSession(
          input,
          generation,
          spec,
          this.deps,
          launch,
          fresh,
          harness ?? undefined
        )
        this.sessions.set(id, session)
        this.starts.track(attempt, session.connection)
        return session
      }
      session = launch.start
        ? await waitForPromiseWithSignal(launch.start(launch.command, spawn), attempt.signal)
        : spawn()
      const spawned = providerSpawnedProcessIdentity(
        input,
        `${name} RPC`,
        this.deps.readProcessStartTime
      )
      if (session.connection.pid !== undefined) {
        await spawned.onSpawned(session.connection.pid)
      }
      const process = await spawned.read(session.connection.pid)
      if (session.connection.closed || attempt.signal.aborted) {
        throw new Error(`${name} exited while starting`)
      }
      return {
        process,
        acquisitionGeneration: session.generation
      }
    } catch (error) {
      harness?.close()
      if (!session) {
        throw error instanceof AgentSessionPreSpawnError ||
          error instanceof AgentSessionAcquisitionExitUnprovenError
          ? error
          : new AgentSessionPreSpawnError(error)
      }
      const result = await session.close(false).catch(() => null)
      if (result?.root === 'exited') {
        if (session.connection.processless) {
          throw new AgentSessionAcquisitionExitProvenError(error)
        }
        throw new AgentSessionAcquisitionRootExitObservedError(error)
      }
      this.starts.retainFailed(id, session.connection)
      throw new AgentSessionAcquisitionExitUnprovenError(error)
    } finally {
      this.starts.end(attempt)
      this.acquiring.delete(id)
    }
  }

  private async prepareHarness(
    { identity }: StructuredAgentSessionAcquireInput,
    generation: string,
    lineage: PiRpcResolvedLaunch
  ): Promise<HarnessSession | null> {
    const { harness, logger } = this.deps
    this.watchTrajectoryGrants()
    if (!lineage.harness || !harness) {
      return null
    }
    const { hostId: host, workspaceId: workspace, sessionId: session } = identity
    const scope = { host, workspace, session, generation }
    return HarnessSession.prepare({
      ...lineage.harness,
      scope,
      agentName: this.name,
      lineage,
      folder: lineage.cwd,
      records: harness.records,
      chatContext: harness.chatContext,
      checks: () => harness.checkPlan(session),
      knowledge: () => harness.projectKnowledge(session),
      capabilities: harness.capabilities,
      views: () => harness.reportViews(session),
      delegation: () => harness.delegation(session),
      ownership: () => harness.changeOwnership(session),
      trajectory: harness.trajectory
        ? {
            live: (sessionId: string) =>
              this.sessions.get(sessionId)?.trajectoryPublisher.summary() ?? null,
            history: harness.trajectory.historyService,
            beginQuery: (sessionId: string) =>
              this.sessions.get(sessionId)?.trajectoryPublisher.beginQuery() ?? null,
            project: (sessionId: string, projection, token, scope?: string | null) =>
              this.sessions.get(sessionId)?.trajectoryPublisher.project(projection, token, scope)
          }
        : undefined,
      logger
    })
  }

  contextStanding: NonNullable<StructuredAgentSessionAdapter['contextStanding']> = (
    sessionId,
    _agent,
    id: string = PINNED_CONTEXT_CONTRACT.id
  ) => {
    const extension = this.deps.profile?.harnessExtension
    if (!extension) {
      return { state: 'unsupported' }
    }
    if (!extension.approved()?.modules.includes(id)) {
      return { state: 'off', reason: 'turned-off' }
    }
    const session = this.sessions.get(sessionId)
    return session && !session.connection.closed
      ? (session.harness?.standing(id) ?? { state: 'off', reason: 'not-running' })
      : { state: 'waiting' }
  }

  showsReports: NonNullable<StructuredAgentSessionAdapter['showsReports']> = () => {
    const extension = this.deps.profile?.harnessExtension
    return extension ? (extension.approved()?.modules.includes(PRESENT_CONTRACT.id) ?? false) : null
  }

  changeOwners: NonNullable<StructuredAgentSessionAdapter['changeOwners']> = () =>
    this.deps.profile?.harnessExtension?.approved()?.modules.includes(OWNERSHIP_CONTRACT.id)
      ? (this.deps.harness?.capabilities.ownership ?? null)
      : null

  open: NonNullable<StructuredAgentSessionAdapter['open']> = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (
      !session ||
      session.input.fence !== input.fence ||
      session.generation !== input.acquisitionGeneration ||
      session.connection.closed
    ) {
      throw new Error(`${this.name} child changed before it opened`)
    }
    return session.open(input.signal)
  }

  dispatch: StructuredAgentSessionAdapter['dispatch'] = async (input) => {
    const session = this.session(input.sessionId, input.fence)
    return dispatchPiRpcMessage(
      session,
      input,
      this.deps.logger,
      () => this.sessions.get(input.sessionId) === session
    )
  }

  compact: NonNullable<StructuredAgentSessionAdapter['compact']> = async (input) =>
    compactPiRpcSession(this.session(input.sessionId, input.fence), input.command)

  cancelTurn: StructuredAgentSessionAdapter['cancelTurn'] = async (input) => {
    const session = this.session(input.sessionId, input.fence)
    const turnId = input.resolveLiveTurnId ? input.resolveLiveTurnId() : session.lane.openTurnId
    if (input.turnId !== undefined && input.turnId !== turnId) {
      return { cancelled: false }
    }
    if (!turnId && !session.turns.holdsDispatch) {
      return { cancelled: false }
    }
    session.turns.stop()
    session.dialogs.cancelAll()
    await session.connection.request('abort', {}, { timeoutMs: 2_000 })
    return { cancelled: true, ...(turnId ? { turnId } : {}) }
  }
  stopEndsSession(): boolean {
    return true
  }
  awaitStoppedRequestEnd: NonNullable<StructuredAgentSessionAdapter['awaitStoppedRequestEnd']> =
    async (id, at) => {
      const session = this.sessions.get(id)
      const turn = session?.lane.openTurnId
      if (!session) {
        return
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        if (turn) {
          await Promise.race([
            session.lane.whenTurnLeaves(turn),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, Math.max(0, at + 2_000 - Date.now()))
              timer.unref()
            })
          ])
        }
      } finally {
        clearTimeout(timer)
      }
      try {
        await session.connection.request('get_state', {}, { timeoutMs: 1_000 })
      } catch (error) {
        this.deps.logger.warn(`${this.name} checkpoint could not be read before stopping`, {
          scope: 'pi-stop-checkpoint',
          sessionId: id,
          error
        })
      }
    }
  routePromptCancel(): { kind: 'dismiss' } {
    return { kind: 'dismiss' }
  }
  dismissPrompt: NonNullable<StructuredAgentSessionAdapter['dismissPrompt']> = (input) =>
    this.session(input.sessionId, input.fence).dialogs.respond(
      input.itemId,
      null,
      input.commit,
      input.answer
    )
  answerPrompt: StructuredAgentSessionAdapter['answerPrompt'] = (input) =>
    this.session(input.sessionId, input.fence).dialogs.respond(
      input.itemId,
      input.response,
      input.commit
    )
  setOption: StructuredAgentSessionAdapter['setOption'] = (input) => {
    const session = this.session(input.sessionId, input.fence)
    return applyPiRpcSessionOption(
      session.connection,
      session.selected,
      input.key,
      input.value,
      { signal: input.signal },
      session.optionProof,
      this.name
    )
  }
  readOptions: NonNullable<StructuredAgentSessionAdapter['readOptions']> = async (input) =>
    this.session(input.sessionId, input.fence).readOptions()
  readCommands = (id: string) => this.sessions.get(id)?.startup.commands
  subscribeSubagentTranscript: NonNullable<
    StructuredAgentSessionAdapter['subscribeSubagentTranscript']
  > = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (!session?.openedLink || session.connection.closed) {
      input.onFrame({ type: 'ended', reason: 'session-closed' })
      return { unsubscribe: async () => {} }
    }
    return session.transcripts.subscribe(input.runId, input.onFrame)
  }
  holdsDispatch(id: string): boolean {
    return this.sessions.get(id)?.turns.holdsDispatch ?? false
  }
  heldSends(id: string): ReadonlySet<string> | undefined {
    return this.sessions.get(id)?.heldSends
  }
  holdsLiveProviderProcess(id: string, generation: string): boolean {
    const session = this.sessions.get(id)
    return session?.generation === generation && !session.connection.closed
  }

  async closeSession(id: string, requested = true): Promise<boolean> {
    const session = this.sessions.get(id)
    if (!session) {
      return true
    }
    const result = await session.close(requested)
    if (result.root !== 'exited') {
      return false
    }
    if (result.tree !== 'exited') {
      throw new AgentSessionAcquisitionRootExitObservedError(
        new Error(`${this.name} root exit observed`)
      )
    }
    return true
  }
  releaseAcquisition(input: { sessionId: string }): Promise<boolean> {
    return this.closeSession(input.sessionId)
  }
  hasOwnedAcquisition(sessionId: string): boolean {
    return this.sessions.has(sessionId)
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
    if (!session?.connection.closed || session.connection.rootVerdict !== 'exited') {
      return
    }
    this.sessions.delete(id)
    const retirement = session.retire()
    this.retiring.add(retirement)
    void retirement.then(() => this.retiring.delete(retirement))
  }
  async closeAll(): Promise<void> {
    this.stopProgressWatch?.()
    this.stopGrantWatch?.()
    this.stopFollowing?.()
    await Promise.all([...this.sessions.keys()].map((id) => this.closeSession(id)))
  }
  async drainObservedExits(): Promise<void> {
    await Promise.all([
      ...this.retiring,
      ...[...this.sessions.values()].map((session) => session.drainObservedExit())
    ])
  }
  private get name(): string {
    return this.deps.profile?.displayName ?? 'Pi'
  }
  private session(id: string, fence: number): PiRpcSession {
    const session = this.sessions.get(id)
    if (
      !session ||
      session.input.fence !== fence ||
      session.connection.closed ||
      !session.openedLink
    ) {
      throw new Error(`${this.name} session is not live under this fence`)
    }
    return session
  }
}
