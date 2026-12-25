// One chat's link to its approved Pi extension. It outlives connections: the extension connects
// again after a reload, while what the host stored and is still owed stays here.

import { randomUUID } from 'node:crypto'
import type { Socket } from 'node:net'
import {
  HARNESS_BRIDGE_LIMITS,
  HARNESS_BRIDGE_VERSIONS,
  harnessExtensionFrameSchema,
  harnessHelloSchema,
  type HarnessBridgeRefusal,
  type HarnessBridgeScope,
  type HarnessCall,
  type HarnessHello,
  type HarnessHostFrame,
  type HarnessReply
} from '../../../shared/harness-bridge/harness-bridge-frames'
import type { ChatReports } from '../../native-chat/agent-session-wire/structured-agent-session-view-publishing'
import type { ChatCheckPlan } from '../../native-chat/check-plan/host-check-plan'
import { JsonlRpcPeer, type JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type { ChatCapabilities } from './chat-capabilities'
import type { HarnessBridgeRecords, HarnessCommandRecord } from './harness-bridge-records'
import { callDigest, HarnessCallReceipts } from './harness-call-receipts'
import { HarnessRunTurns } from './harness-run-turns'
import { HarnessToolStarts } from './harness-tool-starts'
import {
  HarnessBridgeError,
  type HostHarnessModule,
  type HostModuleCall,
  type PiToolReport,
  type RunBoundary
} from './host-module'

const HELLO_TIMEOUT_MS = 10_000
const CONNECT_DEADLINE_MS = 10_000
const COMMAND_DEADLINE_MS = 5_000
const EVENT_DEADLINE_MS = 10_000

export type HarnessBridgeOptions = {
  scope: HarnessBridgeScope
  /** The modules that may act now; read for every message, so one turned off stops at once. */
  enabled: () => ReadonlySet<string>
  modules: readonly HostHarnessModule[]
  records: HarnessBridgeRecords
  checks?: () => ChatCheckPlan | null
  runBoundary?: () => Promise<RunBoundary>
  capabilities?: ChatCapabilities
  /** Read for every call: the host can come later than its first chat. */
  views?: () => ChatReports | null
  /** Whether the file Pi just loaded, or loaded again, still holds the approved code. */
  verifyExtension: () => boolean
  /** `reason` is Pi's own: `startup`, `reload` and so on. */
  onConnected?: (reason: string) => void
  onRefused: (reason: HarnessBridgeRefusal) => void
  /** The extension stayed away, or left and did not come back. */
  onAbsent: () => void
  /** How many of a module's commands nobody has confirmed, whenever that changes. */
  onUnconfirmed: (module: string, waiting: number) => void
  onCommandRefused: (module: string, code: string) => void
  onNote?: (module: string, text: string | null) => void
  log: (message: string, error?: unknown) => void
  commandDeadlineMs?: number
  connectDeadlineMs?: number
}

type Connection = {
  socket: Socket
  peer: JsonlRpcPeer
  helloTimer: ReturnType<typeof setTimeout>
  hello: HarnessHello | null
  /** Set once welcome: the modules the extension was last told are on. */
  modules: ReadonlySet<string> | null
}

export class HarnessBridge {
  private connection: Connection | null = null
  private sessionFile: string | null = null
  private closed = false
  /** Runs while a chat that should have its extension has none. */
  private absence: ReturnType<typeof setTimeout> | undefined
  private refused = false
  private readonly turns = new HarnessRunTurns()
  private readonly tools = new HarnessToolStarts()
  private readonly receipts = new HarnessCallReceipts()
  /** Commands sent on this connection and still within their deadline. */
  private readonly awaiting = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly reported = new Map<string, number>()

  constructor(private readonly options: HarnessBridgeOptions) {}

  /** Pi told the host which session it opened; an extension speaking for another is refused. */
  sessionOpened(file: string): void {
    this.sessionFile = file
    this.reportUnconfirmed()
    this.awaitExtension()
    this.welcomeWhenKnown()
  }

  /** The person turned modules on or off. */
  modulesChanged(): void {
    const enabled = this.options.enabled()
    this.stopModules((id) => !enabled.has(id))
    const { connection } = this
    if (!connection?.hello || !connection.modules) {
      return
    }
    const before = connection.modules
    const modules = this.modulesOn(connection.hello)
    if (modules.length === before.size && modules.every((id) => before.has(id))) {
      return
    }
    connection.modules = new Set(modules)
    this.send(connection, { type: 'modules', scope: this.options.scope, modules })
    this.reconcile(connection, new Set(modules.filter((id) => !before.has(id))))
  }

  /** Pi began an agent run, which the host records under `turnId`. */
  runStarted(turnId: string | null): void {
    this.turns.started(turnId)
  }

  /** The agent run goes on under another turn. */
  runContinuesIn(turnId: string): void {
    this.turns.continuesIn(turnId)
  }

  /** Pi reported a tool call, whose row is on its way to the chat. */
  toolStarted(toolCallId: string): void {
    this.tools.start(toolCallId)
  }

  /** The same, for the modules that go by what Pi itself says of a call. */
  toolReported(report: PiToolReport, turnId: string | null): void {
    const enabled = this.options.enabled()
    for (const { contract, toolReported } of this.options.modules) {
      if (enabled.has(contract.id) && this.connection?.modules?.has(contract.id)) {
        const note: HostModuleCall['note'] = (text) => this.options.onNote?.(contract.id, text)
        toolReported?.(report, { turnId, note })
      }
    }
  }

  readonly accept = (socket: Socket): void => {
    if (this.closed) {
      socket.destroy()
      return
    }
    const peer = new JsonlRpcPeer(
      socket,
      socket,
      {
        onRecord: (record) => this.receive(connection, record),
        onClose: () => this.disconnected(connection),
        onDiagnostic: (message) => this.options.log(message)
      },
      { maxLineBytes: HARNESS_BRIDGE_LIMITS.frameBytes, maxQueuedWriteBytes: 1024 * 1024 }
    )
    const helloTimer = setTimeout(() => this.refuse(connection, 'invalid-hello'), HELLO_TIMEOUT_MS)
    helloTimer.unref()
    const connection: Connection = { socket, peer, helloTimer, hello: null, modules: null }
    if (this.connection) {
      this.refuse(connection, 'already-connected')
    } else {
      this.connection = connection
    }
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.stopModules(() => true)
    clearTimeout(this.absence)
    const { connection } = this
    if (connection) {
      connection.peer.close()
      this.disconnected(connection)
    }
  }

  private stopModules(isOver: (id: string) => boolean): void {
    for (const module of this.options.modules) {
      if (isOver(module.contract.id)) {
        module.stopped?.()
      }
    }
  }

  private awaitExtension(): void {
    clearTimeout(this.absence)
    if (this.closed || this.refused || this.sessionFile === null) {
      return
    }
    this.absence = setTimeout(
      this.options.onAbsent,
      this.options.connectDeadlineMs ?? CONNECT_DEADLINE_MS
    )
    this.absence.unref()
  }

  private send(connection: Connection, frame: HarnessHostFrame): void {
    void connection.peer.send(frame).catch((error: unknown) => {
      if (!connection.peer.closed) {
        this.options.log('A harness bridge message could not be sent', error)
        connection.peer.close()
      }
    })
  }

  private refuse(connection: Connection, reason: HarnessBridgeRefusal): void {
    clearTimeout(connection.helloTimer)
    this.send(connection, { type: 'refused', reason, versions: HARNESS_BRIDGE_VERSIONS })
    connection.socket.end()
    if (this.connection === connection) {
      // The refusal already says why nothing runs.
      this.refused = true
      clearTimeout(this.absence)
    }
    this.options.onRefused(reason)
  }

  private disconnected(connection: Connection): void {
    clearTimeout(connection.helloTimer)
    connection.socket.destroy()
    if (this.connection !== connection) {
      return
    }
    this.connection = null
    this.receipts.cancelAll()
    for (const timer of this.awaiting.values()) {
      clearTimeout(timer)
    }
    this.awaiting.clear()
    this.reportUnconfirmed()
    this.awaitExtension()
  }

  private receive(connection: Connection, record: JsonlRpcRecord): void {
    if (this.connection !== connection || connection.socket.writableEnded) {
      return
    }
    const { modules } = connection
    if (!modules) {
      const hello = connection.hello ? null : harnessHelloSchema.safeParse(record)
      if (!hello?.success) {
        this.refuse(connection, 'invalid-hello')
        return
      }
      // Waiting for Pi to name its session is the host's doing, not a bad hello.
      clearTimeout(connection.helloTimer)
      connection.hello = hello.data
      this.welcomeWhenKnown()
      return
    }
    const frame = harnessExtensionFrameSchema.safeParse(record)
    if (!frame.success) {
      this.rejectShape(connection, record)
    } else if (!this.inScope(frame.data.scope)) {
      // It speaks for another chat or process, so nothing else it says is trusted either.
      this.refuse(connection, 'session-mismatch')
    } else if (frame.data.type === 'cancel') {
      this.receipts.cancel(frame.data.id)
    } else if (frame.data.type === 'reply') {
      this.commandAnswered(frame.data)
    } else {
      void this.answer(connection, modules, frame.data)
    }
  }

  private rejectShape(connection: Connection, record: JsonlRpcRecord): void {
    this.options.log('Refused a harness bridge message its schema does not allow')
    if (typeof record.id !== 'string' || record.type === 'reply') {
      return
    }
    const answer = { id: record.id.slice(0, 128), scope: this.options.scope }
    const error = { code: 'invalid' as const }
    this.send(
      connection,
      record.type === 'event'
        ? { type: 'nack', ...answer, error }
        : { type: 'reply', ...answer, ok: false, error }
    )
  }

  private inScope(scope: HarnessBridgeScope): boolean {
    const own = this.options.scope
    return (
      scope.host === own.host &&
      scope.workspace === own.workspace &&
      scope.session === own.session &&
      scope.generation === own.generation
    )
  }

  /** Waits for Pi to name its session, so an extension that is quicker can't vouch for itself. */
  private welcomeWhenKnown(): void {
    const { connection, sessionFile } = this
    if (!connection?.hello || connection.modules || sessionFile === null) {
      return
    }
    const { hello } = connection
    const version = HARNESS_BRIDGE_VERSIONS.findLast((known) => hello.versions.includes(known))
    if (version === undefined) {
      this.refuse(connection, 'version-unsupported')
      return
    }
    if (!this.options.verifyExtension()) {
      this.refuse(connection, 'extension-changed')
      return
    }
    if (hello.sessionFile !== sessionFile) {
      this.refuse(connection, 'session-mismatch')
      return
    }
    clearTimeout(this.absence)
    this.refused = false
    const modules = this.modulesOn(hello)
    connection.modules = new Set(modules)
    this.send(connection, {
      type: 'welcome',
      version,
      scope: this.options.scope,
      modules,
      limits: HARNESS_BRIDGE_LIMITS
    })
    this.options.onConnected?.(hello.reason)
    this.reconcile(connection, connection.modules)
  }

  private modulesOn(hello: HarnessHello): string[] {
    return [...this.options.enabled()].filter(
      (id) => hello.modules.includes(id) && this.module(id) !== undefined
    )
  }

  private module(id: string): HostHarnessModule | undefined {
    return this.options.modules.find(({ contract }) => contract.id === id)
  }

  /** The module when both sides have it and it is on right now. */
  private usableModule(modules: ReadonlySet<string>, id: string): HostHarnessModule {
    const module = modules.has(id) && this.options.enabled().has(id) ? this.module(id) : undefined
    if (!module) {
      throw new HarnessBridgeError('module-off')
    }
    return module
  }

  private async answer(
    connection: Connection,
    modules: ReadonlySet<string>,
    frame: HarnessCall
  ): Promise<void> {
    const to = { id: frame.id, scope: frame.scope }
    let answer: HarnessHostFrame
    try {
      const deadlineMs = frame.type === 'request' ? frame.deadlineMs : EVENT_DEADLINE_MS
      const result = await this.receipts.answer(
        frame.id,
        callDigest(frame),
        deadlineMs,
        (signal) => this.work(modules, frame, signal),
        // A question asked again is answered from what is allowed now, never from a kept answer.
        frame.type === 'event'
      )
      answer =
        frame.type === 'event' ? { type: 'ack', ...to } : { type: 'reply', ...to, ok: true, result }
    } catch (thrown) {
      const error = this.explained(thrown)
      answer =
        frame.type === 'event'
          ? { type: 'nack', ...to, error }
          : { type: 'reply', ...to, ok: false, error }
    }
    if (this.connection === connection) {
      this.send(connection, answer)
    }
  }

  private explained(thrown: unknown): { code: HarnessBridgeError['code']; message?: string } {
    if (thrown instanceof HarnessBridgeError) {
      return { code: thrown.code, message: thrown.message }
    }
    this.options.log('A harness module could not answer', thrown)
    return { code: 'failed' }
  }

  private async work(
    modules: ReadonlySet<string>,
    frame: HarnessCall,
    signal: AbortSignal
  ): Promise<unknown> {
    this.usableModule(modules, frame.module)
    const turnId = await this.turns.turnOf(frame.run, signal)
    signal.throwIfAborted()
    // Asked again: turned off meanwhile, it would take back what `stopped` let go of.
    const module = this.usableModule(modules, frame.module)
    const call = this.moduleCall(module, turnId, frame.run, signal)
    if (frame.type === 'request') {
      const request = Object.hasOwn(module.requests, frame.name)
        ? module.requests[frame.name]
        : undefined
      if (!request) {
        throw new HarnessBridgeError('unknown-message')
      }
      return request(frame.params, call)
    }
    const event = Object.hasOwn(module.events, frame.name) ? module.events[frame.name] : undefined
    if (!event) {
      throw new HarnessBridgeError('unknown-message')
    }
    const { id, name } = frame
    const payload = event.parse(frame.payload)
    const added = this.options.records.addEvent(
      this.options.scope.session,
      { id, module: module.contract.id, name, turnId, payload },
      module.contract.keepLatest?.[name]
    )
    switch (added) {
      case 'stored':
        this.settleStored(() => event.stored(payload, call))
        return null
      case 'duplicate':
        return null
      case 'conflict':
        throw new HarnessBridgeError('id-reused')
      case 'full':
        throw new HarnessBridgeError('storage-full')
      case 'unavailable':
        throw new HarnessBridgeError('storage-unavailable')
    }
  }

  /** The event is safely stored, so what follows from it can't take its acknowledgement back. */
  private settleStored(follow: () => void): void {
    try {
      follow()
    } catch (error) {
      this.options.log('A harness module failed after its event was stored', error)
    }
  }

  private moduleCall(
    { contract }: HostHarnessModule,
    turnId: string | null,
    run: number | null,
    signal: AbortSignal
  ): HostModuleCall {
    const { records, scope, capabilities, views, runBoundary } = this.options
    return {
      turnId,
      scope,
      signal,
      turnOf: (known) => this.turns.rememberedTurnOf(known, signal),
      checks: this.options.checks?.() ?? null,
      runBoundary: runBoundary ?? null,
      capabilities: capabilities ?? null,
      views: views?.() ?? null,
      toolStarted: (toolCallId) => this.tools.whenStarted(toolCallId),
      reported: (name, schema) =>
        records.eventPayloads(scope.session, contract.id, name).map((value) => schema.parse(value)),
      remember: (name, id, value) => records.remember(scope.session, contract.id, name, id, value),
      command: (name, command, params) =>
        this.command(
          { id: randomUUID(), module: contract.id, name, params: command.params.parse(params) },
          run
        ),
      note: (text) => this.options.onNote?.(contract.id, text)
    }
  }

  private command(command: HarnessCommandRecord, run: number | null): void {
    const { records, scope, log } = this.options
    const waiting = records.unconfirmedCommands(scope.session)?.length ?? 0
    if (waiting >= HARNESS_BRIDGE_LIMITS.waiting) {
      log('Too many harness commands are unconfirmed, so another was not sent')
      return
    }
    if (!records.addCommand(scope.session, command)) {
      log('A harness command could not be stored, so it was not sent')
      return
    }
    if (this.connection?.modules) {
      this.deliver(this.connection, command, run)
    }
    this.reportUnconfirmed()
  }

  private deliver(connection: Connection, command: HarnessCommandRecord, run: number | null): void {
    const deadlineMs = this.options.commandDeadlineMs ?? COMMAND_DEADLINE_MS
    this.watch(command.id, deadlineMs)
    this.send(connection, {
      type: 'command',
      scope: this.options.scope,
      run,
      deadlineMs,
      ...command
    })
  }

  private watch(id: string, deadlineMs: number): void {
    const timer = setTimeout(() => {
      this.awaiting.delete(id)
      this.reportUnconfirmed()
    }, deadlineMs)
    timer.unref()
    this.awaiting.set(id, timer)
  }

  /** Settles what `modules` were left open, oldest first, so the newest value lands last. */
  private reconcile(connection: Connection, modules: ReadonlySet<string>): void {
    const { records, scope } = this.options
    for (const command of records.unconfirmedCommands(scope.session) ?? []) {
      const contract = modules.has(command.module)
        ? this.module(command.module)?.contract.commands[command.name]
        : undefined
      if (contract?.repeat === 'safe') {
        this.deliver(connection, command, null)
      } else if (contract) {
        this.watch(command.id, this.options.commandDeadlineMs ?? COMMAND_DEADLINE_MS)
        this.send(connection, { type: 'ask', id: command.id, scope })
      }
    }
  }

  private commandAnswered(reply: HarnessReply): void {
    const { records, scope, onCommandRefused, log } = this.options
    const command = records.unconfirmedCommands(scope.session)?.find(({ id }) => id === reply.id)
    if (!command) {
      return
    }
    clearTimeout(this.awaiting.get(reply.id))
    this.awaiting.delete(reply.id)
    const unknown = !reply.ok && reply.error.code === 'unknown-command'
    const contract = this.module(command.module)?.contract.commands[command.name]
    const understood = !reply.ok || contract?.result.safeParse(reply.result).success === true
    if (unknown || !understood) {
      log('A harness command was answered without saying whether it ran')
    } else {
      records.settleCommand(scope.session, reply.id)
      if (!reply.ok) {
        onCommandRefused(command.module, reply.error.code)
      }
    }
    this.reportUnconfirmed()
  }

  /** Commands still inside their deadline aren't overdue, so they aren't counted yet. */
  reportUnconfirmed(): void {
    const { records, scope, onUnconfirmed } = this.options
    const unconfirmed = records.unconfirmedCommands(scope.session)
    // Unknown isn't zero: a closed database must not make a lost answer look settled.
    if (!unconfirmed) {
      return
    }
    const waiting = new Map([...this.reported.keys()].map((module) => [module, 0]))
    for (const { id, module } of unconfirmed) {
      if (!this.awaiting.has(id)) {
        waiting.set(module, (waiting.get(module) ?? 0) + 1)
      }
    }
    for (const [module, count] of waiting) {
      if (this.reported.get(module) !== count) {
        this.reported.set(module, count)
        onUnconfirmed(module, count)
      }
    }
  }
}
