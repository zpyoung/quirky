// The modules of one Pi process: the socket its extension connects to, and the rows that say how
// they are doing. Everything here can fail without the chat noticing.

import { HARNESS_BRIDGE_SOCKET_ENV } from '../../../shared/harness-bridge/harness-bridge-frames'
import type {
  HarnessBridgeRefusal,
  HarnessBridgeScope
} from '../../../shared/harness-bridge/harness-bridge-frames'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/structured-agent-session-logger'
import { HarnessBridge } from './harness-bridge'
import type { HarnessBridgeRecords } from './harness-bridge-records'
import { listenForHarnessExtension, type HarnessBridgeSocket } from './harness-bridge-socket'
import {
  extensionProblemNote,
  HarnessChatNotes,
  type HarnessChatNotesDeps
} from './harness-chat-notes'
import type { HarnessExtensionPlan } from './harness-extension-plan'
import { HOST_HARNESS_MODULES } from './host-modules'

type HarnessSessionInput = {
  plan: HarnessExtensionPlan
  scope: HarnessBridgeScope
  agentName: string
  records: HarnessBridgeRecords
  logger: StructuredAgentSessionLogger
}

export class HarnessSession {
  private notes: HarnessChatNotes | null = null
  /** Notes made before the chat could take rows. */
  private readonly owed: ((notes: HarnessChatNotes) => void)[] = []
  private problem: string | null

  private constructor(
    private readonly input: HarnessSessionInput,
    private readonly bridge: HarnessBridge | null,
    private readonly socket: HarnessBridgeSocket | null
  ) {
    const { plan, agentName } = input
    const problem = plan.problem ?? (plan.copy && !socket ? 'no-socket' : null)
    this.problem = problem ? extensionProblemNote(problem, agentName, plan) : null
  }

  static async prepare(input: HarnessSessionInput): Promise<HarnessSession> {
    const { plan, scope, logger } = input
    const log = (message: string, error?: unknown): void =>
      logger.warn(message, {
        scope: 'pi-harness-bridge',
        sessionId: scope.session,
        ...(error === undefined ? {} : { error })
      })
    for (const { id, runs, reason, detail } of plan.standings) {
      if (runs === 'off') {
        log(`Harness module ${id} is off: ${reason}${detail ? ` (${detail})` : ''}`)
      }
    }
    const { copy } = plan
    if (!copy) {
      return new HarnessSession(input, null, null)
    }
    const bridge: HarnessBridge = new HarnessBridge({
      scope,
      enabled: plan.enabled,
      modules: HOST_HARNESS_MODULES,
      records: input.records,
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
      onCommandRefused: (module, code) => session.note((notes) => notes.refused(module, code)),
      log
    })
    let socket: HarnessBridgeSocket | null = null
    try {
      socket = await listenForHarnessExtension(bridge.accept)
    } catch (error) {
      log('The harness bridge could not listen', error)
    }
    const session: HarnessSession = new HarnessSession(input, bridge, socket)
    return session
  }

  /** What the start adds for the extension: nothing unless its approval and its code still hold. */
  launchAdditions(): { args: readonly string[]; env: Record<string, string> } {
    const { plan, agentName } = this.input
    if (!plan.copy || !this.socket) {
      return { args: [], env: {} }
    }
    if (!plan.mayLoad()) {
      this.problem = extensionProblemNote('changed', agentName, plan)
      return { args: [], env: {} }
    }
    return {
      args: ['-e', plan.copy.path],
      env: { [HARNESS_BRIDGE_SOCKET_ENV]: this.socket.path }
    }
  }

  /** Pi named its session and the chat takes rows. */
  opened(sessionFile: string, deps: Omit<HarnessChatNotesDeps, 'agentName'>): void {
    const notes = new HarnessChatNotes({ agentName: this.input.agentName, ...deps })
    this.notes = notes
    notes.modules(this.input.plan, this.problem)
    for (const owed of this.owed.splice(0)) {
      owed(notes)
    }
    this.bridge?.sessionOpened(sessionFile)
  }

  runStarted(turnId: string | null): void {
    this.bridge?.runStarted(turnId)
  }

  /** Call it while the chat still takes rows, so what stayed unconfirmed is written down. */
  close(): void {
    this.bridge?.close()
    void this.socket?.close()
  }

  private connected(): void {
    this.problem = null
    this.note((notes) => notes.modules(this.input.plan, null))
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
    this.note((notes) => notes.modules(this.input.plan, this.problem))
  }

  private note(write: (notes: HarnessChatNotes) => void): void {
    if (this.notes) {
      write(this.notes)
    } else {
      this.owed.push(write)
    }
  }
}
