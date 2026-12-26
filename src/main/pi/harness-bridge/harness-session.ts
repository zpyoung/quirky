// The modules of one Pi process: the socket its extension connects to, and the rows that say how
// they are doing. Everything here can fail without the chat noticing.

import { HARNESS_BRIDGE_SOCKET_ENV } from '../../../shared/harness-bridge/harness-bridge-frames'
import type {
  HarnessBridgeRefusal,
  HarnessBridgeScope
} from '../../../shared/harness-bridge/harness-bridge-frames'
import type { ChatContextStanding } from '../../../shared/chat-context/chat-context'
import type { ChatContext } from '../../native-chat/chat-context/chat-context'
import { sessionIdFromFileName } from '../../ai-vault/session-scanner-accumulator'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/structured-agent-session-logger'
import type { ChatReports } from '../../native-chat/agent-session-wire/structured-agent-session-view-publishing'
import type { ChatCheckPlan } from '../../native-chat/check-plan/host-check-plan'
import type { ChatDelegation } from '../../native-chat/delegation/chat-delegation'
import type { ChatOwnership } from '../../native-chat/change-ownership/chat-ownership'
import type { ChatKnowledge } from '../../native-chat/project-knowledge/host-project-knowledge'
import { PROJECT_KNOWLEDGE_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import { TraceRecorder } from '../../trajectory-capture/trace-recorder'
import {
  ChatCapabilities,
  type HarnessCapabilitySources,
  type HarnessChat
} from './chat-capabilities'
import { HarnessBridge } from './harness-bridge'
import type { HarnessBridgeRecords } from './harness-bridge-records'
import { listenForHarnessExtension, type HarnessBridgeSocket } from './harness-bridge-socket'
import {
  extensionProblemNote,
  HarnessChatNotes,
  type HarnessChatNotesDeps
} from './harness-chat-notes'
import type { HarnessExtensionPlan } from './harness-extension-plan'
import { rememberHarnessStart } from './harness-start-record'
import { describePiBoltBuild } from './harness-module-standing'
import type { PiToolReport, RunBoundary } from './host-module'
import { hostHarnessModules } from './host-modules'
import type { TrajectoryHostDeps } from './trajectory-history-module'
import {
  journaledToolCalls,
  journaledTurns,
  piTraceOrigin,
  type PiSessionLineage
} from './trajectory-module'

const PRODUCER = 'pi-bolt'

type HarnessSessionInput = {
  plan: HarnessExtensionPlan
  scope: HarnessBridgeScope
  agentName: string
  lineage: PiSessionLineage
  records: HarnessBridgeRecords
  chatContext: ChatContext
  checks: () => ChatCheckPlan | null
  knowledge: () => ChatKnowledge | null
  workspaceKind: HarnessChat['workspaceKind']
  /** The folder Pi runs in. */
  folder: string
  capabilities: HarnessCapabilitySources
  views: () => ChatReports | null
  delegation: () => ChatDelegation | null
  ownership: () => ChatOwnership | null
  logger: StructuredAgentSessionLogger
  trajectory?: TrajectoryHostDeps
}

type Log = (message: string, error?: unknown) => void

export class HarnessSession {
  private notes: HarnessChatNotes | null = null
  /** Whether Pi was handed the extension, and so should connect. */
  private loaded = false
  private readonly stopFollowing: () => void
  private stopKnowledge: (() => void) | undefined
  /** Notes made before the chat could take rows. */
  private readonly owed: ((notes: HarnessChatNotes) => void)[] = []
  private problem: string | null
  private readBoundary: (() => Promise<RunBoundary>) | null = null

  private constructor(
    private readonly input: HarnessSessionInput,
    private readonly bridge: HarnessBridge,
    private readonly socket: HarnessBridgeSocket | null,
    private readonly trace: TraceRecorder,
    private readonly log: Log
  ) {
    const { plan, agentName } = input
    const problem = plan.problem ?? (plan.copy && !socket ? 'no-socket' : null)
    this.problem = problem ? extensionProblemNote(problem, agentName, plan) : null
    this.stopFollowing = plan.onChanged(() => this.approvalChanged())
  }

  static async prepare(input: HarnessSessionInput): Promise<HarnessSession> {
    const { plan, scope, logger } = input
    const log: Log = (message, error) =>
      logger.warn(message, {
        scope: 'pi-harness-bridge',
        sessionId: scope.session,
        ...(error === undefined ? {} : { error })
      })
    for (const { id, runs, reason, detail } of plan.standings()) {
      if (runs === 'off') {
        log(`Harness module ${id} is off: ${reason}${detail ? ` (${detail})` : ''}`)
      }
    }
    const trace = new TraceRecorder({
      scope: {
        host: scope.host,
        workspace: scope.workspace,
        session: scope.session,
        agent: PRODUCER
      },
      generation: scope.generation,
      producer: PRODUCER,
      producerVersion: plan.build?.version ?? null,
      gate: input.capabilities.traces ?? (() => null),
      log
    })
    const chat = { ...scope, workspaceKind: input.workspaceKind }
    const bridge: HarnessBridge = new HarnessBridge({
      scope,
      enabled: plan.enabled,
      // Without a host to show it, a card would only cost the chat a failed call.
      settings: () => ({
        present: { cards: input.views() ? plan.cards() : 'text' },
        // Unlicensed hosts keep the exact previous settings shape.
        ...(input.capabilities.agentManifest ? { 'pinned-context': { manifest: true } } : {})
      }),
      modules: hostHarnessModules(
        trace,
        input.chatContext,
        input.records,
        plan.qualifies,
        input.capabilities,
        { ...chat, folder: input.folder, delegation: input.delegation, ownership: input.ownership },
        input.trajectory
      ),
      records: input.records,
      checks: input.checks,
      runBoundary: async () => {
        if (!session.readBoundary) {
          throw new Error('The chat has no open Pi session')
        }
        return session.readBoundary()
      },
      // Another module may send it, but only while the person has this one on.
      knowledge: () =>
        plan.enabled().has(PROJECT_KNOWLEDGE_CONTRACT.id) ? input.knowledge() : null,
      capabilities: new ChatCapabilities(chat, input.capabilities, log),
      views: input.views,
      verifyExtension: () => plan.holdsCode(),
      onConnected: (reason) => {
        if (reason === 'reload') {
          log('Pi loaded the harness extension again from its approved copy')
        }
        session.connected()
      },
      onRefused: (reason) => session.refused(reason),
      onAbsent: () => session.stopped('not-connected'),
      onUnconfirmed: (module, waiting) =>
        session.note((notes) => notes.unconfirmed(module, waiting)),
      onNote: (module, text, how) => session.note((notes) => notes.said(module, text, how)),
      onCommandRefused: (module, code) => session.note((notes) => notes.refused(module, code)),
      log
    })
    let socket: HarnessBridgeSocket | null = null
    if (plan.copy) {
      try {
        socket = await listenForHarnessExtension(bridge.accept)
      } catch (error) {
        log('The harness bridge could not listen', error)
      }
    }
    const session: HarnessSession = new HarnessSession(input, bridge, socket, trace, log)
    return session
  }

  /** What the start adds for the extension: nothing unless its approval and its code still hold. */
  launchAdditions(): { args: readonly string[]; env: Record<string, string> } {
    const { plan, agentName } = this.input
    if (!plan.copy || !this.socket) {
      return { args: [], env: {} }
    }
    if (!plan.mayLoad()) {
      const problem = plan.turnedOn().size > 0 ? 'changed' : 'turned-off'
      this.problem = extensionProblemNote(problem, agentName, plan)
      return { args: [], env: {} }
    }
    this.loaded = true
    return {
      args: ['-e', plan.copy.path],
      env: { [HARNESS_BRIDGE_SOCKET_ENV]: this.socket.path }
    }
  }

  /** Pi named its session and the chat takes rows. */
  opened(
    sessionFile: string,
    deps: Omit<HarnessChatNotesDeps, 'agentName'>,
    readBoundary: () => Promise<RunBoundary>
  ): void {
    this.safely(() => {
      this.readBoundary = readBoundary
      const notes = new HarnessChatNotes({ agentName: this.input.agentName, ...deps })
      this.notes = notes
      this.noteModules()
      for (const owed of this.owed.splice(0)) {
        owed(notes)
      }
      const attempt = sessionIdFromFileName(sessionFile)
      const { records, scope, plan } = this.input
      rememberHarnessStart(records, scope.session, attempt, plan, this.loaded)
      this.trace.opened({
        attempt,
        origin: piTraceOrigin(this.input.lineage),
        toolCalls: () => journaledToolCalls(deps.visitItems),
        turns: () => journaledTurns(deps.visitItems)
      })
      if (this.loaded) {
        this.stopKnowledge ??= this.input
          .knowledge()
          ?.onDecided((waiting) => this.safely(() => this.bridge.knowledgeDecided(waiting)))
        this.bridge.sessionOpened(sessionFile)
      } else {
        this.bridge.reportUnconfirmed()
      }
    })
  }

  /** Whether a module can act in this process now, and why not. */
  standing(module: string): ChatContextStanding {
    const { plan } = this.input
    if (!plan.turnedOn().has(module)) {
      return { state: 'off', reason: 'turned-off' }
    }
    const standing = plan.standings().find(({ id }) => id === module)
    if (standing?.reason === 'not-tested' || standing?.reason === 'does-not-work') {
      return { state: 'off', reason: standing.reason, build: describePiBoltBuild(plan.build) }
    }
    return standing && standing.runs !== 'off' && this.loaded && this.problem === null
      ? { state: 'on' }
      : { state: 'off', reason: 'not-running' }
  }

  runStarted(turnId: string | null): void {
    this.bridge.runStarted(turnId)
  }

  runContinuesIn(turnId: string): void {
    this.bridge.runContinuesIn(turnId)
  }

  /** Pi said that a tool call started or ended. */
  toolReported(report: PiToolReport, turnId: string | null): void {
    this.safely(() => this.bridge.toolReported(report, turnId))
    if (report.phase === 'start') {
      this.bridge.toolStarted(report.toolCallId)
    }
  }

  /** Call it while the chat still takes rows, so what stayed unconfirmed is written down. */
  close(): void {
    this.stopFollowing()
    this.stopKnowledge?.()
    this.safely(() => this.bridge.close())
    void this.socket?.close()
  }

  /** Call it once the chat stored how the process left every turn and call. */
  chatEnded(): void {
    this.trace.close().catch((error: unknown) => this.log('Quirky could not end a trace', error))
  }

  private approvalChanged(): void {
    this.safely(() => {
      this.bridge.modulesChanged()
      this.noteModules()
      this.input.views()?.cards.accessChanged()
    })
  }

  private connected(): void {
    this.problem = null
    this.noteModules()
  }

  private refused(reason: HarnessBridgeRefusal): void {
    // A second connection is turned away; the first one still works.
    if (reason === 'already-connected') {
      return
    }
    this.stopped(reason)
  }

  private stopped(problem: Parameters<typeof extensionProblemNote>[0]): void {
    this.problem = extensionProblemNote(problem, this.input.agentName, this.input.plan)
    this.noteModules()
  }

  private noteModules(): void {
    const { plan } = this.input
    this.note((notes) => {
      if (!this.loaded && plan.turnedOn().size > 0 && plan.decidedSince()) {
        notes.waitForNextStart()
      } else {
        notes.modules(plan, this.problem)
      }
    })
  }

  private safely(work: () => void): void {
    try {
      work()
    } catch (error) {
      this.log('The harness bridge failed', error)
    }
  }

  private note(write: (notes: HarnessChatNotes) => void): void {
    if (this.notes) {
      write(this.notes)
    } else {
      this.owed.push(write)
    }
  }
}
