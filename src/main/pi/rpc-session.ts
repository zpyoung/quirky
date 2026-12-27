import {
  agentSessionFailureFact,
  providerDiagnostic,
  providerDiagnosticOf
} from '../../shared/agent-session-failure'
import type {
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionLifecycleEvent,
  AgentSessionDispatchOutcome
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import { providerTimelineSink } from '../native-chat/agent-session-timeline/provider-timeline-plan'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  JsonlRpcAgentConnection,
  type JsonlRpcAgentConnectionOptions
} from '../jsonl-rpc/agent-connection'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import { JsonlRpcResponseError } from '../jsonl-rpc/peer'
import { piRpcToolEventSchema } from './rpc-protocol'
import { readPiRpcRunBoundary } from './rpc-run-boundary'
import { PiRpcTurns } from './rpc-turns'
import { PiRpcDialogCallbacks } from './rpc-dialog-callbacks'
import { readPiRpcSessionOptions } from './rpc-options'
import { trajectoryLivePublisher, type TrajectoryLivePublisher } from './rpc-progress-summary'
import { withLiveCatalogListing } from '../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type { PiRpcResolvedLaunch } from './rpc-launch-resolution'
import type { StructuredAgentSessionProviderOpenResult } from '../native-chat/agent-session-wire/structured-agent-session-provider-open-contract'
import type { AgentSessionProviderHandleLink } from '../../shared/agent-session-provider-handle'
import type { HarnessSession } from './harness-bridge/harness-session'
import { PiRpcSessionStartup } from './rpc-session-startup'
import { builtInPiRpcProfile, type PiRpcAgentProfile } from './rpc-agent-profile'
import { PiRpcAgentData } from './rpc-agent-data'
import { PiRpcProgressObserver } from './rpc-progress-observer'
import { PiRpcProgressRecovery, type PiProgressMode } from './rpc-progress-recovery'
import {
  createCheckpointDeltaTracker,
  resolvePiProgressMode,
  type PiCheckpointSnapshot
} from './rpc-session-progress'
import { PiRpcSubagents } from './rpc-subagents'
import { PiRpcSubagentTranscripts } from './rpc-subagent-transcripts'
import type { AgentChildWorkEvidence } from '../../shared/agent-status-child-work-evidence'

export type PiRpcConnection = Pick<
  JsonlRpcAgentConnection,
  | 'request'
  | 'send'
  | 'close'
  | 'pauseReading'
  | 'resumeReading'
  | 'pid'
  | 'closed'
  | 'rootVerdict'
  | 'processless'
  | 'lastCloseResult'
  | 'onExit'
>
export type PiRpcSessionDeps = {
  openConnection?: (
    launch: ProviderProcessLaunch,
    handlers: JsonlRpcAgentConnectionOptions
  ) => PiRpcConnection
  onLifecycle: (event: StructuredAgentSessionLifecycleEvent) => void
  onSettled: (input: {
    sessionId: string
    clientMessageId: string
    fence: number
    outcome: AgentSessionDispatchOutcome
  }) => void
  logger: StructuredAgentSessionLogger
  /** A plugin agent's profile; absent, built-in Pi. */
  profile?: PiRpcAgentProfile
  /** The child work the host holds the chat's process open for. */
  onChildWorkEvidence?: (sessionId: string, evidence: AgentChildWorkEvidence[]) => void
  /** Opt-in observation-only stall detection (FAB-53), read per chat. Off by default; never steers. */
  progressObservation?: boolean | (() => boolean)
  /** Opt-in progress mode (FAB-53, FAB-56, FAB-77); wins over progressObservation and is read again at each turn boundary. */
  progressMode?: PiProgressMode | (() => PiProgressMode)
  onProgressModeChanged?: (listener: () => void) => () => void
  /** Whether an independent consult surface is installed on this host (FAB-56 offers). */
  consultAvailable?: () => boolean
  /** Real candidate-checkpoint preview text under the stable objective revision (#1713); null when none. */
  checkpointPreview?: (sessionId: string) => Promise<string | null>
  /**
   * Elapsed unverified ms the progress matcher reports as time-without-gain (FAB-53).
   * Absent hosts keep the pattern off; no turn is started or steered by either value.
   */
  progressUnverifiedMs?: number | (() => number | null)
  checkpointSnapshot?: (sessionId: string) => Promise<PiCheckpointSnapshot | null>
  /** Whether the check plan shows pending verification for this chat; null when unknown. */
  verificationPending?: (sessionId: string) => Promise<boolean | null>
}

/** Both repeat messages Pi already streamed, so a long run can push them past the line limit. */
const PI_UNREAD_BODY_TYPES = ['agent_end', 'turn_end']

/** One child owns its transport, dialect, dialogs and timeline, including shutdown retries. */
export class PiRpcSession {
  readonly connection: PiRpcConnection
  readonly lane: JsonlRpcTimelineLane
  readonly turns: PiRpcTurns
  readonly dialogs: PiRpcDialogCallbacks
  readonly profile: PiRpcAgentProfile
  readonly transcripts: PiRpcSubagentTranscripts
  private readonly data: PiRpcAgentData
  private readonly subagents: PiRpcSubagents
  readonly progress: PiRpcProgressObserver | null
  readonly recovery: PiRpcProgressRecovery | null
  readonly selected = new Map<string, string>()
  /** The sends this child holds: each from its handover until its settlement. */
  readonly heldSends = new Set<string>()
  readonly optionProof = {
    current: new Map<string, string>(),
    writes: new Map<string, symbol>(),
    effortPicked: false
  }
  readonly startup: PiRpcSessionStartup
  initialOptions: Readonly<Record<string, string>> = {}
  openedLink: AgentSessionProviderHandleLink | null = null
  requestedClose = false
  private publishedExit = false
  readonly trajectoryPublisher: TrajectoryLivePublisher
  private failedCause?: Error
  private exitDelivery: Promise<void> = Promise.resolve()
  private releaseAfterExit?: () => void

  constructor(
    readonly input: StructuredAgentSessionAcquireInput,
    readonly generation: string,
    launch: ProviderProcessLaunch,
    private readonly deps: PiRpcSessionDeps,
    private readonly resolvedLaunch: PiRpcResolvedLaunch,
    /** A new Pi session starts on its config's model; a resumed or forked one keeps its own. */
    readonly resolvesConfig = false,
    readonly harness?: HarnessSession
  ) {
    this.profile = deps.profile ?? builtInPiRpcProfile()
    const name = this.profile.displayName
    const sink = input.events && providerTimelineSink(input.events)
    if (!sink) {
      throw new Error(`${name} structured chat requires the shared timeline sink`)
    }
    const diagnose = (message: string, error?: unknown) =>
      deps.logger.warn(message, {
        scope: 'pi-extension-data',
        sessionId: input.identity.sessionId,
        ...(error === undefined ? {} : { error })
      })
    this.lane = new JsonlRpcTimelineLane({
      sink,
      sessionId: input.identity.sessionId,
      agent: this.profile.agent,
      generation,
      namespace: input.identity.sessionId,
      pauseReading: () => this.connection?.pauseReading(),
      resumeReading: () => this.connection?.resumeReading(),
      onFailed: (reason) => this.fail(new Error(reason)),
      onInputAccepted: (clientMessageId) =>
        this.settle(clientMessageId, {
          state: 'accepted',
          providerIdentity: { provider: 'quirky', clientMessageId }
        })
    })
    this.data = new PiRpcAgentData({
      apply: (events) => this.lane.apply(events),
      journal: () => sink.journalItems(),
      diagnostic: diagnose
    })
    const resolveProgressMode = (): PiProgressMode => resolvePiProgressMode(deps)
    const checkpointTracker = createCheckpointDeltaTracker(deps, input.identity.sessionId)
    const priorGuidanceTexts = (): string[] => {
      const texts: string[] = []
      try {
        sink.journalItems()?.visitItems((_itemId, _sequence, body) => {
          if (body.kind === 'status') {
            texts.push(JSON.stringify(body))
          }
        })
      } catch {
        return []
      }
      return texts
    }
    const progressOn = typeof deps.progressMode === 'function' || resolveProgressMode() !== 'off'
    this.progress = progressOn
      ? new PiRpcProgressObserver(input.identity.sessionId, {
          onEvent: () => this.trajectoryPublisher.publish(),
          onModeChanged: () => this.recovery?.syncMode(),
          workspacePath: launch.cwd ?? null,
          unverifiedMs:
            typeof deps.progressUnverifiedMs === 'function'
              ? deps.progressUnverifiedMs()
              : (deps.progressUnverifiedMs ?? null),
          enabled: () => resolveProgressMode() !== 'off',
          announce: (text) => {
            if (resolveProgressMode() !== 'off') {
              this.lane.apply([{ type: 'activity', text }])
            }
          }
        })
      : null
    this.trajectoryPublisher = trajectoryLivePublisher(
      () => this.progress,
      () => this.turns.context.snapshot(),
      (key, value) => this.data.hostJson(key, value)
    )
    this.subagents = new PiRpcSubagents({
      apply: (events) => this.lane.apply(events),
      publish: (evidence) => deps.onChildWorkEvidence?.(input.identity.sessionId, evidence),
      settled: (runId) => this.transcripts.finish(runId)
    })
    this.transcripts = new PiRpcSubagentTranscripts({
      request: (command, params) => this.connection.request(command, params, { timeoutMs: 5_000 }),
      hasFinished: (runId) => this.subagents.hasFinished(runId),
      diagnostic: diagnose
    })
    this.turns = new PiRpcTurns({
      lane: this.lane,
      generation,
      agentName: name,
      data: this.data,
      subagents: this.subagents,
      ...(this.progress ? { progress: this.progress } : {}),
      boundary: () => {
        void this.recovery?.atBoundary({
          working: this.turns.working,
          stopped: this.turns.stopSignal.aborted,
          ended: this.turns.hasEnded(),
          compacting: this.turns.isCompacting()
        })
      },
      objectiveChanged: () => {
        checkpointTracker.reset()
        this.recovery?.newObjective()
      },
      turnGuidance: () => this.recovery,
      dropped: diagnose,
      send: (frame) => this.connection.send(frame),
      request: (command, params, options) => this.connection.request(command, params, options),
      settled: (id, outcome) => this.settle(id, outcome),
      idle: () => this.dialogs.cancelAll(),
      failed: (error) => this.fail(error),
      diagnostic: (error) =>
        deps.logger.warn(`${name} context usage could not be read`, {
          scope: 'pi-context-usage',
          sessionId: input.identity.sessionId,
          error
        })
    })
    this.recovery = this.progress
      ? new PiRpcProgressRecovery({
          observer: this.progress,
          mode: resolveProgressMode,
          // Boundary guidance lands after the turn ends, where activity events are
          // dropped; a conversation status item is journaled either way.
          announce: (text) => {
            if (resolveProgressMode() !== 'off') {
              const short = /progress-guidance:([0-9a-f]{16})/.exec(text)?.[1] ?? 'note'
              this.lane.apply([
                {
                  type: 'item.update',
                  item: `progress-guidance:${short}`,
                  scope: 'conversation',
                  body: { kind: 'status', text }
                }
              ])
            }
          },
          ...(deps.consultAvailable ? { consultAvailable: deps.consultAvailable } : {}),
          ...(deps.checkpointPreview
            ? {
                checkpointPreview: () =>
                  deps.checkpointPreview?.(input.identity.sessionId) ?? Promise.resolve(null)
              }
            : {}),
          guard: async () => {
            // Read stop, mode and scope only after the verification await settles, so a
            // stop landing during that read is never captured in a stale snapshot; unknown
            // verification (null) suppresses guidance rather than reading as safe.
            const verificationPending = deps.verificationPending
              ? await deps.verificationPending(input.identity.sessionId).catch(() => null)
              : null
            const checkpoint = await checkpointTracker.delta(resolveProgressMode() !== 'off')
            return {
              stopped: this.turns.stopSignal.aborted,
              mode: resolveProgressMode(),
              scope: this.progress?.objectiveScope() ?? '',
              verificationPending,
              checkpoint,
              ...this.turns.liveState()
            }
          },
          priorEvidence: priorGuidanceTexts
        })
      : null
    this.dialogs = new PiRpcDialogCallbacks(
      this.lane,
      (frame) => this.connection.send(frame),
      (error) => this.fail(error),
      this.data,
      name
    )
    this.connection = (
      deps.openConnection ?? ((spec, handlers) => new JsonlRpcAgentConnection(spec, handlers))
    )(launch, {
      peer: { unreadBodyTypes: PI_UNREAD_BODY_TYPES },
      onRecord: (frame) => {
        if (frame.type === 'extension_ui_request') {
          this.dialogs.receive(frame)
        } else if (frame.type === 'subagent_entries' || frame.type === 'subagent_events') {
          this.transcripts.receive(frame)
        } else {
          const turnBefore = this.lane.openTurnId
          this.turns.receive(frame)
          const turn = this.lane.openTurnId
          if (frame.type === 'agent_start') {
            this.harness?.runStarted(turn)
          } else if (turnBefore !== null && turn !== null && turn !== turnBefore) {
            this.harness?.runContinuesIn(turn)
          } else if (frame.type === 'tool_execution_start' || frame.type === 'tool_execution_end') {
            const { data: tool } = piRpcToolEventSchema.safeParse(frame)
            if (tool) {
              const phase = frame.type === 'tool_execution_start' ? 'start' : 'end'
              this.harness?.toolReported({ ...tool, phase }, turn)
            }
          }
        }
      },
      onClose: (error) => this.fail(error),
      onDiagnostic: (message) =>
        deps.logger.warn(message, { scope: 'pi-rpc', sessionId: input.identity.sessionId }),
      onExit: (error) => {
        this.exitDelivery = this.exit(error)
          .catch((cause: unknown) =>
            deps.logger.error(`${name} exit publication failed`, {
              scope: 'pi-exit',
              sessionId: input.identity.sessionId,
              error: cause
            })
          )
          .finally(() => this.releaseAfterExit?.())
      }
    })
    this.startup = new PiRpcSessionStartup(
      input,
      this.connection,
      deps,
      resolvesConfig,
      (state) => {
        this.lane.apply(this.turns.context.setModel(state.model ?? undefined, Date.now()))
      },
      () => this.failedCause
    )
  }

  revokeTrajectoryObservation = (): void => this.progress?.revoke()

  async submit(...args: Parameters<PiRpcTurns['submit']>): ReturnType<PiRpcTurns['submit']> {
    const [clientMessageId] = args
    this.heldSends.add(clientMessageId)
    let outcome: AgentSessionDispatchOutcome | undefined
    try {
      outcome = await this.turns.submit(...args)
      return outcome
    } finally {
      // Admitted, it stays held until its settlement; anything else was answered here.
      if (outcome?.state !== 'admitted') {
        this.heldSends.delete(clientMessageId)
      }
    }
  }

  async open(signal: AbortSignal): Promise<StructuredAgentSessionProviderOpenResult> {
    const result = await this.startup.run(this.resolvedLaunch, signal)
    this.initialOptions = {
      ...(result.reportedOptions.model ? { model: result.reportedOptions.model } : {}),
      ...(result.reportedOptions.effort ? { effort: result.reportedOptions.effort } : {})
    }
    this.openedLink = result.link ?? null
    if (result.link) {
      const notes: Parameters<HarnessSession['opened']>[1] = {
        apply: (events) => this.lane.apply(events),
        visitItems: (visit) => this.input.events?.journalItems?.()?.visitItems(visit),
        // The plugin SDK names a module's status `quirky:<module>`; one with no text clears it.
        clearStatus: (module) =>
          this.data.decoration({
            type: 'extension_ui_request',
            method: 'setStatus',
            statusKey: `quirky:${module}`
          })
      }
      this.harness?.opened(result.link.handle.nativeId, notes, () => readPiRpcRunBoundary(this))
    }
    this.optionProof.current = new Map(Object.entries(this.initialOptions))
    void this.startup
      .readAfterOpen(this.generation, result.reportedOptions)
      .catch((error: unknown) =>
        this.deps.logger.warn(`${this.profile.displayName} startup reports failed`, {
          scope: 'pi-startup-reports',
          sessionId: this.input.identity.sessionId,
          error
        })
      )
    return result
  }

  /** What the child reports now; only the start says what its config resolved. */
  async readOptions() {
    return withLiveCatalogListing(await readPiRpcSessionOptions(this.connection))
  }

  async close(requested = true): ReturnType<PiRpcConnection['close']> {
    this.requestedClose ||= requested
    this.dialogs.cancelAll()
    return this.connection.close()
  }

  fail(error: Error): void {
    this.failedCause ??= error
    const name = this.profile.displayName
    this.deps.logger.error(`${name} RPC session failed`, {
      scope: 'pi-rpc',
      sessionId: this.input.identity.sessionId,
      error
    })
    if (!this.openedLink) {
      return
    }
    void this.close(false)
      .then((result) => {
        if (result.root !== 'exited') {
          this.deps.logger.warn(`${name} process exit is unverifiable`, {
            scope: 'pi-stop',
            sessionId: this.input.identity.sessionId
          })
        }
      })
      .catch((cause: unknown) =>
        this.deps.logger.error(`${name} process cleanup failed`, {
          scope: 'pi-stop',
          sessionId: this.input.identity.sessionId,
          error: cause
        })
      )
  }

  drainObservedExit = (): Promise<void> => this.exitDelivery

  retire = (): Promise<void> =>
    new Promise((resolve) => {
      this.releaseAfterExit = () => {
        this.releaseAfterExit = undefined
        void this.lane.drained().then(() => {
          this.trajectoryPublisher.expire()
          this.data.dispose()
          this.lane.dispose()
          resolve()
        })
      }
      if (this.publishedExit) {
        void this.exitDelivery.then(() => this.releaseAfterExit?.())
      }
    })

  private async exit(error: Error): Promise<void> {
    if (this.publishedExit) {
      return
    }
    this.publishedExit = true
    const observedAt = Date.now()
    this.input.events?.observeExit?.(this.heldSends, observedAt)
    this.failedCause ??= error
    this.dialogs.cancelAll()
    this.turns.end()
    this.transcripts.close()
    this.subagents.ended(observedAt)
    this.harness?.close()
    // Owed values land before the seal: a sealed lane ignores them.
    this.data.flush()
    // The lane is sealed once finalized, so the end event travels with the final transfer.
    this.lane.finalize({
      type: 'session.ended',
      verdict: { state: 'interrupted', completedAt: observedAt }
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.lane.drained(),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            this.deps.logger.warn(
              `${this.profile.displayName} final timeline did not drain before exit publication`,
              {
                scope: 'pi-exit-drain',
                sessionId: this.input.identity.sessionId
              }
            )
            resolve()
          }, 2_000)
          timer.unref()
        })
      ])
    } finally {
      clearTimeout(timer)
    }
    this.harness?.chatEnded()
    const cause = this.failedCause ?? error
    this.deps.onLifecycle({
      type: 'ended',
      sessionId: this.input.identity.sessionId,
      fence: this.input.fence,
      acquisitionGeneration: this.generation,
      observedAt,
      cause: this.requestedClose ? 'requested-close' : 'unexpected-exit',
      reason: cause.message,
      failure: agentSessionFailureFact('providerExited', {
        detail:
          providerDiagnosticOf(cause) ??
          providerDiagnosticOf(error) ??
          (cause instanceof JsonlRpcResponseError
            ? providerDiagnostic(cause.message, 'person')
            : undefined)
      })
    })
  }

  private settle(clientMessageId: string, outcome: AgentSessionDispatchOutcome): void {
    this.trajectoryPublisher.publish()
    this.heldSends.delete(clientMessageId)
    this.deps.onSettled({
      sessionId: this.input.identity.sessionId,
      clientMessageId,
      fence: this.input.fence,
      outcome
    })
  }
}
