import { randomUUID } from 'node:crypto'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import type { AgentSessionRewindParams } from '../../../shared/agent-session-rewind'
import type {
  AgentSessionSwitchHarnessParams,
  AgentSessionSwitchHarnessResult
} from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import {
  switchStructuredAgentSessionHarness,
  type HarnessSwitchPorts
} from '../harness-switch/harness-switch-operation'
import { rewindStructuredAgentSession } from './structured-agent-session-rewind'
import { createStructuredAgentSessionRewindCheckpoints } from '../checkpoints/rewind-checkpoint-host'
import { StructuredConversationCommandController } from './structured-conversation-command-controller'
// Structured agent-session host: where the lease, journal, and provider adapter meet.
// Mutations share one durable admission path and serialize per session. A conversation is reached
// only through `conversation`, which opens it at rest; an agent is started only by work that needs
// it, and the idle sweep is the one thing that puts it to rest.

import type { AgentSessionSubscribeInput } from './structured-agent-session-subscribers'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session-record'
import { createRestartReconciler } from './structured-agent-session-restart-reconcile'
import { StructuredAgentSessionTaskQueue } from './structured-agent-session-task-queue'
import * as providerSupport from './structured-agent-session-provider-support'
import * as reveal from './structured-agent-session-reveal'
import { structuredAgentSessionOwnerStatus } from './structured-agent-session-owner-status'
import { StructuredAgentSessionHostRuntimeState } from './structured-agent-session-host-runtime-state'
import { structuredAgentSessionEntryDelegates } from './structured-agent-session-create'
import type { StructuredAgentSessionLifetimeContext } from './structured-agent-session-host-lifetime'
import * as agentStart from './structured-agent-session-agent-start'
import { createStructuredAgentSessionHostMutationContext } from './structured-agent-session-host-mutation-wiring'
import * as lifetime from './structured-agent-session-conversation-lifetime'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import { createStructuredAgentSessionTabSurface as createTabs } from './structured-agent-session-host-tabs'
import {
  structuredAgentSessionMutationDelegates,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-host-mutations'
import { flushStructuredAgentSessionHost } from './structured-agent-session-host-teardown'
import { closeStructuredAgentSessionConversationUnderSerialize } from './structured-agent-session-host-lifetime'
import type * as HostTypes from './structured-agent-session-host-types'
import { StructuredAgentSessionEventRecovery } from './structured-agent-session-event-recovery'
import { StructuredAgentSessionBackgroundTaskChannel } from './structured-agent-session-background-task-channel'
import { StructuredAgentSessionClientDelivery } from './structured-agent-session-client-delivery'
import { StructuredAgentSessionSharedSkills } from './structured-agent-session-shared-skills'
import { StructuredAgentSessionConversations } from './structured-agent-session-conversations'
import {
  createStructuredAgentSessionRestartResume,
  type StructuredAgentSessionRestartResume
} from './structured-agent-session-restart-resume-host'
import { structuredAgentSessionRestartResumeSurfaces } from './structured-agent-session-restart-resume-wiring'
import * as conversation from './structured-agent-session-host-delivery'
import { wireStructuredAgentSessionQueuedMessages } from './structured-agent-session-queued-wiring'
import * as sessionLogger from './structured-agent-session-logger'
import { hostStructuredAgentSessionCurrentWork } from './structured-agent-session-host-current-work'
import { createHostTurnObserver } from './structured-agent-session-turn-observer'
import {
  createHostPlanObserver,
  recordPermissionMode
} from './structured-agent-session-plan-observer'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  isAgentChatPermissionMode
} from '../../../shared/agent-chat-permission-mode'
import { sleepStructuredAgentSessionWorkspace } from './structured-agent-session-workspace-sleep'
import {
  BRAINSTORM_CALLER_KEY,
  createHostBrainstorms,
  subscribeBrainstormTurnSettlements
} from '../brainstorm/brainstorm-host-wiring'
import type { BrainstormAgentLaunch } from '../brainstorm/brainstorm-host-types'
import {
  UNAVAILABLE_CONSULT_SERVICE,
  type ConsultService
} from '../consult/consult-service-contract'
import {
  endClosedChatTabSession,
  rewindWithConsults,
  withoutPeerStatus,
  type ConsultSessionLifecycle
} from '../consult/consult-session-lifecycle-hooks'
import type { StructuredAgentSessionStatusSubscriber } from './structured-agent-session-status-feed-deps'
import { installBrainstormReadOnlyGateSource } from '../brainstorm/brainstorm-read-only-gate'
import { installConsultPeerSource } from '../consult-peer-session-gate'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../shared/structured-agent-session-mutation'
import {
  createHostVisuals,
  type VisualOpenInput,
  type VisualPatchInput,
  type VisualUpdateInput,
  type VisualViewInput
} from './structured-agent-session-visuals'
export type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'

export class StructuredAgentSessionHost {
  private readonly conversationCommands = new StructuredConversationCommandController(
    () => this.mutationContext(),
    this
  )
  private readonly turnObserver = createHostTurnObserver(() => this.deps)
  private readonly planObserver = createHostPlanObserver(() => this.deps)
  private readonly visuals = createHostVisuals(() => this.deps)
  /** The brainstorms attached to chats here; see `brainstorm-host-model`. */
  readonly brainstorms = createHostBrainstorms({
    deps: () => this.deps,
    turnHost: this,
    journal: async (sessionId) => (await this.lifetime.conversation(sessionId)).journal,
    heldJournal: (sessionId) => this.sessions.get(sessionId)?.journal,
    setPermissionMode: (sessionId, mode) => this.setBrainstormPermissionMode(sessionId, mode),
    restartAgent: async (sessionId) => {
      await this.restartResume.continueAfterRestart([sessionId], BRAINSTORM_CALLER_KEY)
    },
    agentLaunch: (request) => this.brainstormAgentLaunch(request)
  })
  /** The consults and debates of chats here; what `agentSession.consult.*` calls. */
  consults: ConsultService = UNAVAILABLE_CONSULT_SERVICE
  /** What a rewind and an owner's close tell consults; null until installed. */
  consultLifecycle: ConsultSessionLifecycle | null = null
  /** Set by the brainstorm RPC methods per request: only they hold the context `agent.launch` needs. */
  brainstormAgentLaunch: BrainstormAgentLaunch = () =>
    Promise.reject(new Error('A brainstorm can launch an agent only from an RPC request.'))
  private readonly sessions = new StructuredAgentSessionConversations({
    deliver: (sessionId, journal) => {
      this.subscribers.publish(sessionId, journal)
      this.conversationDelivery.afterCommit(sessionId, journal)
      this.turnObserver.observe(sessionId, journal)
      this.planObserver.observe(sessionId, journal)
      this.brainstorms.observeCommit(sessionId, journal)
    },
    deliverSettleEdge: (id, journal) => this.conversationDelivery.afterSettleEdge(id, journal),
    logger: sessionLogger.deferredStructuredAgentSessionLogger(() => this.deps.logger),
    onOpened: (sessionId) => this.queued.onOpened(sessionId),
    now: () => this.now()
  })
  /** Its `observeRows` reports each held chat's queued cards after every journal publish. */
  readonly queued = wireStructuredAgentSessionQueuedMessages(this.sessions, () =>
    this.mutationContext()
  )
  private readonly sharedSkills = new StructuredAgentSessionSharedSkills({
    deps: () => this.deps,
    republish: () => this.subscribers.republishCommands(),
    now: () => this.now()
  })
  // Every journal publish is activity: the one renewal the idle sweep reads.
  private readonly clientDelivery = new StructuredAgentSessionClientDelivery(
    this.sessions,
    () => this.now(),
    () => this.deps,
    this.queued,
    (sessionId) => this.restartResume.onAgentStarted(sessionId),
    (sessionId) => this.backgroundTasks.publish(sessionId),
    (sessionId) => this.backgroundTasks.read(sessionId),
    this.sharedSkills
  )
  private readonly subscribers = this.clientDelivery.subscribers
  private readonly tasks = new StructuredAgentSessionTaskQueue()
  /** Pre-turn workspace snapshots a rewind restores files from; what `agentSession.rewindCheckpoint` reads. */
  readonly rewindCheckpoints = createStructuredAgentSessionRewindCheckpoints(() => ({
    deps: this.deps,
    sessions: this.sessions,
    conversationDelivery: this.conversationDelivery,
    runtimeState: this.runtimeState,
    clientDelivery: this.clientDelivery
  }))
  private readonly runtimeState: StructuredAgentSessionHostRuntimeState
  private readonly reconcileLeases: ReturnType<typeof createRestartReconciler>
  private readonly restore: ReturnType<typeof reveal.createStructuredAgentSessionHostRestore>
  private readonly lifetime: lifetime.StructuredAgentSessionConversationLifetime
  private readonly conversationDelivery: conversation.StructuredAgentSessionConversationDelivery
  private readonly eventRecovery: StructuredAgentSessionEventRecovery
  private readonly backgroundTasks: StructuredAgentSessionBackgroundTaskChannel
  /** Public because the RPC surface addresses it directly; see the restart-resume collaborator. */
  readonly restartResume: StructuredAgentSessionRestartResume

  constructor(readonly deps: HostTypes.StructuredAgentSessionHostDeps) {
    // Every collaborator reads this copy, so a logger that throws cannot fail what it reports.
    this.deps = deps = sessionLogger.withNeverThrowingLogger(deps)
    this.clientDelivery.watchAtRestCommands(deps.adapter)
    this.sharedSkills.start()
    this.backgroundTasks = new StructuredAgentSessionBackgroundTaskChannel(
      deps,
      this.sessions,
      this.subscribers,
      (sessionId) => this.lifetime.conversation(sessionId),
      this.clientDelivery.readChildWork,
      this.clientDelivery.childWorkIncomplete
    )
    this.runtimeState = new StructuredAgentSessionHostRuntimeState(
      deps,
      this.sessions,
      (id, e) => this.eventRecovery.recoverAfterSinkFailure(id, e),
      (expired) => this.lifetime.expireStartup(expired),
      (sessionId) => this.sharedSkills.toolCallObserver(sessionId)
    )
    this.reconcileLeases = createRestartReconciler({
      store: deps.store,
      probe: (record) => this.runtimeState.probeRecord(record),
      ...(deps.probeOwners ? { probeMany: deps.probeOwners } : {}),
      now: () => this.now()
    })
    this.conversationDelivery = conversation.createStructuredAgentSessionConversationDelivery({
      deps,
      acquireAborts: this.runtimeState.acquireAborts,
      sessions: this.sessions,
      serialize: (sessionId, task) => this.serialize(sessionId, task),
      // Quit drains a delivery start before it evicts, so the child it produces is stopped.
      trackStart: (start) => this.tasks.trackAttach(start),
      startProviderChild: (sessionId, startedFor) =>
        agentStart.claimStructuredAgentSessionAgent(this.attachContext(), sessionId, startedFor),
      deliveryOrder: this.runtimeState.deliveryOrder,
      readiness: (id, child) => this.runtimeState.startupAttempts.readiness(id, child),
      // Put to rest like an idle agent: the stop writes nothing, and the next start is new.
      stopOutgrownAgent: (id) => this.lifetime.stopAgent(id, { cause: 'evict', resting: true }),
      clientDelivery: this.clientDelivery,
      sharedSkills: this.sharedSkills,
      captureTurnBaseline: this.rewindCheckpoints.captureTurnBaseline
    })
    this.restore = reveal.createStructuredAgentSessionHostRestore(deps, {
      reconcileLeases: this.reconcileLeases,
      reconcileRestartLeases: () => this.reconcileLeases(),
      resolveRecovery: (sessionId) => this.runtimeState.resolveRecovery(sessionId),
      serialize: (sessionId, task) => this.serialize(sessionId, task),
      hasSession: this.hasSession,
      // The restorer returns on `hasSession` in this same step, so this never overwrites a live entry.
      onReadable: this.conversationDelivery.adoptOpened,
      onUnopened: (sessionId) => this.tabs.markUnopened(sessionId)
    })
    this.eventRecovery = new StructuredAgentSessionEventRecovery({
      deps,
      store: deps.store,
      sessions: this.sessions,
      flushLifecycle: (sessionId) => this.runtimeState.lifecycleBarrier(sessionId),
      publishStatus: this.clientDelivery.publishStatusAndSettlement,
      generationEnded: this.clientDelivery.publishGenerationEnded,
      serialize: (sessionId, task) => this.tasks.trackAttach(this.serialize(sessionId, task)),
      now: () => this.now(),
      runtimeState: this.runtimeState,
      wakeDelivery: (sessionId) => this.conversationDelivery.loop.wake(sessionId),
      stopStartingChild: (...args) => this.lifetime.stopStartingChild(...args),
      failStartingChild: (...args) => this.lifetime.failStartingChild(...args),
      trackOpen: (open) => this.tasks.trackAttach(open)
    })
    this.restartResume = createStructuredAgentSessionRestartResume(deps, this.sessions, {
      ...structuredAgentSessionRestartResumeSurfaces(this, this.now),
      readChildWork: this.clientDelivery.readChildWork,
      childWorkOpen: this.clientDelivery.childWorkOpen,
      publishStatus: this.clientDelivery.publishStatusAndSettlement
    })
    this.lifetime = lifetime.createStructuredAgentSessionConversationLifetime({
      context: () => this.lifetimeContext(),
      sessions: this.sessions,
      serialize: (sessionId, task) => this.serialize(sessionId, task),
      open: (sessionId) => this.conversationDelivery.open(sessionId),
      // A start in flight is execution under way, even before the loop or an operation sees a child.
      deliveryActive: (id) =>
        this.conversationDelivery.loop.isRunning(id) || this.runtimeState.startFlights.has(id),
      closeStatus: (sessionId, options) => this.clientDelivery.closeSession(sessionId, options),
      childWorkOpen: this.clientDelivery.childWorkOpen
    })
    this.runtimeState.startLeaseRenewal()
    this.lifetime.idleSweep.start()
    installBrainstormReadOnlyGateSource((sessionId) => this.brainstorms.readOnlyGate(sessionId))
    installConsultPeerSource((sessionId) => deps.store.getRecord(sessionId)?.peerOf)
    subscribeBrainstormTurnSettlements(this.clientDelivery, this.brainstorms, deps.logger)
  }

  /** Puts the chat's permission mode where a brainstorm needs it. A child launched in another
   *  mode is put to rest so the chat's next turn starts in this one. */
  private async setBrainstormPermissionMode(sessionId: string, mode: string): Promise<void> {
    const fields = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: mode }
    const result = await this.setOption(
      { callerKey: BRAINSTORM_CALLER_KEY },
      {
        envelope: {
          sessionId,
          clientOperationId: createStructuredAgentSessionOperationId(randomUUID, this.now()),
          expectedRuntimeFence: this.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.setOption',
            sessionId,
            fields
          })
        },
        ...fields
      }
    )
    if (!result.ok) {
      throw new Error(`The chat permission mode could not be set: ${result.refusal.message}`)
    }
    const child = this.sessions.get(sessionId)?.child
    if (child && child.permissionMode !== mode && !(await this.isWorking(sessionId))) {
      await this.serialize(sessionId, () =>
        this.lifetime.stopAgent(sessionId, { cause: 'evict', resting: true })
      )
    }
  }

  private now = (): number => this.deps.now?.() ?? Date.now()

  hasSession = (sessionId: string): boolean => this.sessions.has(sessionId)
  /** Sessions whose agent child is starting or running. */
  loadedSessionIds = (): string[] =>
    [...this.sessions].flatMap(([sessionId, { child }]) => (child ? [sessionId] : []))
  hasLoadedProviders = (): boolean => this.loadedSessionIds().length > 0
  sessionAgent = (sessionId: string) => this.deps.store.getRecord(sessionId)?.provider ?? null

  handleAdapterEvent = (event: Parameters<StructuredAgentSessionEventRecovery['handle']>[0]) =>
    this.eventRecovery.handle(event)

  // Inferred, so the attach context's spread keeps `publishStatus` required.
  private lifetimeContext() {
    return {
      deps: this.deps,
      runtimeState: this.runtimeState,
      sessions: this.sessions,
      now: () => this.now(),
      publishStatus: this.clientDelivery.publishStatus,
      generationEnded: this.clientDelivery.publishGenerationEnded,
      wakeDelivery: (sessionId: string) => this.conversationDelivery.loop.wake(sessionId),
      endExitedChild: this.eventRecovery.endExitedChildUnderSerialize
    } satisfies StructuredAgentSessionLifetimeContext
  }

  /** The host's half of attaching, named so it cannot grow dependencies unnoticed. */
  private attachContext(): StructuredAgentSessionAttachContext {
    return {
      ...this.lifetimeContext(),
      subscribers: this.subscribers,
      tasks: this.tasks,
      reconcileLeases: (sessionId) => this.reconcileLeases(sessionId),
      serialize: (sessionId, task) => this.serialize(sessionId, task),
      openProviderChild: this.eventRecovery.openProviderChild,
      openConversation: this.conversationDelivery.open
    }
  }
  /** Releases a session's resources without ending the conversation; see the lifetime's close.
   *  `user-close` makes a turn it cuts short the user's cancellation; an `evict` leaves it news. */
  close: lifetime.StructuredAgentSessionConversationLifetime['close'] = (sessionId, cause, admit) =>
    endClosedChatTabSession(this, sessionId, cause, this.lifetime.close, admit)

  /** One bounded host-owned snapshot; a tab need not be visible for its child to be stopped. */
  sleepWorkspace = (workspaceId: string, markAsleep?: boolean) =>
    sleepStructuredAgentSessionWorkspace(
      {
        deps: this.deps,
        tasks: this.tasks,
        lifetime: this.lifetime,
        sessions: this.sessions,
        // A start registered after the stop is newer work, as a running delivery is.
        deliveryRunning: (id) =>
          this.conversationDelivery.loop.isRunning(id) || this.runtimeState.startFlights.has(id),
        childWorkIncomplete: this.clientDelivery.childWorkIncomplete,
        publishRecordNotes: this.clientDelivery.publishRecordNotes
      },
      workspaceId,
      markAsleep
    )

  supportsCreate = (location: AgentSessionExecutionLocation, agent: string): boolean =>
    providerSupport.adapterSupportsCreate(this.deps.adapter, location, agent)

  /** Every agent this runtime registered: what `agentSession.agents` publishes. */
  agentDefinitions = () => this.deps.agents.definitions()

  knownAgentIds = (): readonly string[] => providerSupport.knownAgentIds(this.deps)

  private readonly tabs = createTabs(this, this.sessions, this.clientDelivery.forgetStatus)
  listSessionTabs = this.tabs.listSessionTabs
  getPersistedVisibleSessionTabIndex = this.tabs.getPersistedVisibleSessionTabIndex
  getSessionTabId = this.tabs.getSessionTabId
  showSessionTabs = this.tabs.showSessionTabs
  setSessionTabVisibility = this.tabs.setSessionTabVisibility
  notifySessionTabHidden = this.tabs.notifySessionTabHidden
  /** This runtime holds a chat record, readable or not. */
  holdsSessions = (): boolean => this.deps.store.holdsRecords()
  onSessionsHeld = (listener: () => void): (() => void) => this.deps.store.onFirstRecord(listener)

  reconcileRestartLeases = (): Promise<void> => this.restore.reconcileRestartLeases()

  restoreReadableSessions = (sessionIds?: readonly string[]): Promise<void> =>
    this.restore.restoreReadableSessions(sessionIds)

  /** Make one persisted session addressable again; see `structured-agent-session-reveal`. */
  revealSession = (sessionId: string): Promise<HostTypes.StructuredAgentSessionReveal> =>
    reveal.revealStructuredAgentSession(this.deps, sessionId, this.lifetime.conversation)

  private serialize = this.tasks.serialize.bind(this.tasks)

  private readonly entry = structuredAgentSessionEntryDelegates(() => this.attachContext())
  attach = this.entry.attach
  create = this.entry.create

  /** Test barrier: every write has landed by its call's return, so no production path needs it. */
  flushStreamedEvents = (id: string): Promise<void> => this.runtimeState.flushEventSink(id)

  // Trigger inlined rather than imported: `AgentSessionResumeTrigger` in shared is the canonical
  // type, and this file has no line budget left for the import.
  /** Quit: no exit or recovery settled after this starts a child or hands a message over, and the
   *  queue hands no card over. */
  stopDelivery = () => [this.conversationDelivery, this.queued.drain].forEach((d) => d.dispose())

  async flushAllStreamedEvents(options?: { trigger?: 'quit' | 'update' }): Promise<void> {
    this.stopDelivery()
    await flushStructuredAgentSessionHost({
      ...this.lifetimeContext(),
      idleSweep: this.lifetime,
      tasks: this.tasks,
      restartResume: this.restartResume,
      serialize: this.serialize,
      trigger: options?.trigger ?? 'quit'
    }).finally(() => this.clientDelivery.closeAll())
  }

  private mutationContext = (): StructuredAgentSessionMutationContext =>
    createStructuredAgentSessionHostMutationContext({
      deps: this.deps,
      sessions: this.sessions,
      subscribers: this.subscribers,
      lifetime: this.lifetime,
      clientDelivery: this.clientDelivery,
      conversationDelivery: this.conversationDelivery,
      queued: this.queued,
      runtimeState: this.runtimeState,
      attachContext: () => this.attachContext(),
      serialize: (sessionId, task) => this.serialize(sessionId, task),
      now: () => this.now(),
      rewindCheckpoints: this.rewindCheckpoints
    })

  send = this.conversationCommands.send

  queuedMessageSend = this.queued.queuedMessageSend
  queuedMessageDelete = this.queued.queuedMessageDelete
  queuedMessagesResume = this.queued.queuedMessagesResume
  queuedMessageUpdate = this.queued.queuedMessageUpdate
  queuedMessageEditHold = this.queued.queuedMessageEditHold
  queuedMessageMove = this.queued.queuedMessageMove

  waitForSendSettlement = this.clientDelivery.waitForSendSettlement

  private mutations = structuredAgentSessionMutationDelegates(() => this.mutationContext())
  cancel = this.mutations.cancel
  respondToPrompt = this.mutations.respondToPrompt
  setOption: typeof this.mutations.setOption = async (caller, params) => {
    const { sessionId } = params.envelope
    const before = recordPermissionMode(this.deps.store.getRecord(sessionId))
    const result = await this.mutations.setOption(caller, params)
    const journal = this.sessions.get(sessionId)?.journal
    if (
      result.ok &&
      journal &&
      params.key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID &&
      isAgentChatPermissionMode(params.value)
    ) {
      this.planObserver.recordPermissionMode(sessionId, journal, params.value, before)
    }
    return result
  }
  readOptions = this.mutations.readOptions

  rewind = (caller: HostTypes.StructuredAgentSessionCaller, params: AgentSessionRewindParams) =>
    rewindWithConsults(this.consultLifecycle, params, () =>
      rewindStructuredAgentSession(this.mutationContext(), this.attachContext(), caller, params)
    )

  private readonly switchAnswers = new Map<string, AgentSessionSwitchHarnessResult>()

  /** Moves the chat to another harness; `ports` is what only the caller's runtime knows. */
  switchHarness = (
    caller: HostTypes.StructuredAgentSessionCaller,
    params: AgentSessionSwitchHarnessParams,
    ports: HarnessSwitchPorts
  ) =>
    switchStructuredAgentSessionHarness(
      {
        deps: this.deps,
        sessions: this.sessions,
        now: () => this.now(),
        serialize: (sessionId, task) => this.serialize(sessionId, task),
        open: this.conversationDelivery.open,
        closeConversation: (sessionId) =>
          closeStructuredAgentSessionConversationUnderSerialize(
            {
              sessions: this.sessions,
              closeStatus: (id) => {
                const tabs = this.deps.store.getVisibleSessionTabIndex()
                this.clientDelivery.closeSession(id, {
                  listed: !tabs.present || tabs.sessionIds.includes(id)
                })
              }
            },
            sessionId
          ),
        stopAgent: (sessionId, ending) => this.lifetime.stopAgent(sessionId, ending),
        reconcileLeases: (sessionId) => this.reconcileLeases(sessionId),
        readChildWork: this.clientDelivery.readChildWork,
        childWorkOpen: this.clientDelivery.childWorkOpen,
        claimAgent: (sessionId) => agentStart.claimOperationStart(this.attachContext(), sessionId),
        publishStatus: this.clientDelivery.publishStatus,
        answers: this.switchAnswers
      },
      ports,
      params,
      caller
    )

  conversationCommand = this.conversationCommands.run
  /** Undefined means unavailable; an empty array is an authoritative catalog. */
  readCommands = async (sessionId: string) => ({
    commands: await this.clientDelivery.readCommandsSettled(sessionId)
  })

  /** What the chat's skills are now: the registered launch, else the view of a chat that never
   *  started. Undefined when the host knows of none. */
  readSharedSkillLaunch = (sessionId: string) => this.sharedSkills.launchFor(sessionId)

  /** From the record store, never the session map: an idle-released chat has no map entry. */
  handoffStatus = (sessionId: string) => structuredAgentSessionOwnerStatus(this.deps, sessionId)

  history: StructuredAgentSessionBackgroundTaskChannel['history'] = (request, scope) =>
    this.backgroundTasks.history(request, scope)

  /** The fully reduced timeline, for readers that cannot tolerate a page's ambiguity — rows are
   *  revised or tombstoned in place, so an item's ABSENCE from a bounded page proves nothing. */
  journalSnapshot = async (sessionId: string) =>
    (await this.lifetime.conversation(sessionId)).journal.snapshot()

  readTurnProgress = (sessionId: string): { turnId: string; providerActivityAt: number } | null => {
    const journal = this.sessions.get(sessionId)?.journal
    const running = journal?.runningTurn()
    if (!journal || !running) {
      return null
    }
    const fence = journal.itemFence(running.item.itemId)
    const turn = readAgentJournalTurn(running.item.body)
    const providerActivityAt =
      fence === undefined ? undefined : journal.lastProviderActivityAt(fence)
    const start = turn?.requestedAt ?? turn?.startedAt
    return providerActivityAt !== undefined && start !== undefined
      ? { turnId: running.turnId, providerActivityAt: Math.max(start, providerActivityAt) }
      : null
  }

  /** A prompt from the currently owned child; historical or timed-out prompts cannot be answered. */
  readCurrentApproval = (sessionId: string, itemId: string) => {
    const item = this.sessions.get(sessionId)?.journal.item(itemId)
    const fence = this.deps.store.getRecord(sessionId)?.lease.runtimeFence
    return item?.body.kind === 'approval' &&
      item.body.resolution.state === 'pending' &&
      fence !== undefined &&
      this.currentWork(sessionId)?.isCurrentItem(itemId)
      ? { body: item.body, revision: item.revision, fence }
      : null
  }

  /** Whether the chat's own agent is working (a running turn or a send it owes); a closed chat
   *  is opened to read it. */
  isWorking = async (sessionId: string): Promise<boolean> => {
    await this.lifetime.conversation(sessionId)
    return (
      hostStructuredAgentSessionCurrentWork(
        { store: this.deps.store, sessions: this.sessions },
        sessionId
      )?.working() ?? false
    )
  }

  /** The `visual` items an agent shows with `quirky view`; a closed chat is opened to write them. */
  openView = async (sessionId: string, input: VisualOpenInput) =>
    this.visuals.open(sessionId, (await this.lifetime.conversation(sessionId)).journal, input)
  updateView = async (sessionId: string, input: VisualUpdateInput) =>
    this.visuals.update(sessionId, (await this.lifetime.conversation(sessionId)).journal, input)
  patchView = async (sessionId: string, input: VisualPatchInput) =>
    this.visuals.patch(sessionId, (await this.lifetime.conversation(sessionId)).journal, input)
  closeView = async (sessionId: string, input: VisualViewInput) =>
    this.visuals.close(sessionId, (await this.lifetime.conversation(sessionId)).journal, input)
  readView = async (sessionId: string, input: VisualViewInput) =>
    this.visuals.read((await this.lifetime.conversation(sessionId)).journal, input)

  /** A chat's journal, opened at rest when closed: where consults and pings write their items. */
  conversationJournal = async (sessionId: string) =>
    (await this.lifetime.conversation(sessionId)).journal

  /** One item's body by its journal key, without reducing the whole timeline. */
  readItemBody = async (sessionId: string, itemId: string) =>
    (await this.lifetime.conversation(sessionId)).journal.itemBody(itemId)

  /** The host's projection of a held chat's current work (`structuredAgentSessionCurrentWork`). */
  currentWork = this.clientDelivery.readCurrentWork
  readCurrentRequests: StructuredAgentSessionBackgroundTaskChannel['currentRequests'] = (...args) =>
    this.backgroundTasks.currentRequests(...args)

  subscribe = (input: AgentSessionSubscribeInput) => this.backgroundTasks.subscribe(input)

  settleLateDispatch = this.mutations.settleLateDispatch
  /** What the live child holds changed with no row: every reader re-derives current work. */
  publishWorkChanged: (sessionId: string) => void = this.clientDelivery.publishGenerationEnded

  publishChildWorkEvidence = this.clientDelivery.publishChildWork
  unsubscribe = (sessionId: string, id: string): void => this.subscribers.close(sessionId, id)

  /** Every session's projected status for session lists; unlike `subscribe`, retains nothing. */
  subscribeStatus = (subscriber: StructuredAgentSessionStatusSubscriber) =>
    this.clientDelivery.subscribeStatus(withoutPeerStatus(subscriber, this.deps.store))
  publishConversationName = this.clientDelivery.publishConversationName
  /** A record change that rides the status summary, such as a peer's retirement. */
  publishRecordNotes = this.clientDelivery.publishRecordNotes
  regenerateConversationName = (sessionId: string): boolean =>
    this.deps.conversationNaming?.regenerate(sessionId) ?? false

  /** Turns that settle, and prompts raised, from now on. Live-only: nothing missed is replayed. */
  subscribeTurnCompletions = this.clientDelivery.subscribeTurnCompletions
  readStatusSummary = this.clientDelivery.readStatusSummary

  /** Test rigs only: the collaborators the host builds itself, typed, for tests that drive them. */
  collaboratorsForTests = () => ({
    sessions: this.sessions,
    subscribers: this.subscribers,
    runtimeState: this.runtimeState,
    conversationDelivery: this.conversationDelivery,
    lifetime: this.lifetime,
    serialize: this.serialize
  })
}
