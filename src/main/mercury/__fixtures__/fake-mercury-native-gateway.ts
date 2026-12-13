// A scripted stand-in for a Mercury owner's native WebSocket, for client tests. It keeps the parts
// of the wire contract the client depends on: one-use tickets, gateway.ready, runtime.describe and
// rpc.discover, create deduplication by request id, admission deduplication by submission id,
// per-session sequences and replay epochs, cursor replay on resume, host policy bindings that end
// with the connection that made them, and owner restarts that leave started work unknown.

import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { FakeLease } from './fake-mercury-lease'
import { fakeDescription, FAKE_DISCOVERED_METHODS } from './fake-mercury-discovery'
import {
  approvalPayload,
  fakeBinding,
  FakeRefusal,
  isJson,
  readFrame,
  receiptOf,
  revokeFakePolicy,
  type FakeAdmission,
  type FakeSession,
  type Json
} from './fake-mercury-wire'
import type { MercurySessionTicket } from '../mercury-owner-readiness'
import type { MercuryRuntimeFeatures } from '../mercury-runtime-capabilities'

export type { FakeAdmission } from './fake-mercury-wire'

export type FakeRequest = { connection: number; method: string; params: Json }

/** What a test does when a submission is admitted; the default leaves the turn running. */
export type FakeTurnScript = (turn: { session: string; admission: FakeAdmission }) => void

export class FakeMercuryNativeGateway {
  readonly profileId = '/fake/profile/data'
  instanceId = `instance-${randomUUID()}`
  authorityEpoch = 1
  readonly requests: FakeRequest[] = []
  describeOverride: (described: Json) => Json = (described) => described
  discoverOverride: (methods: string[]) => string[] = (methods) => methods
  readyOverride: (ready: Json) => Json = (ready) => ready
  negotiatedOverride: (runtime: MercuryRuntimeFeatures) => MercuryRuntimeFeatures = (runtime) =>
    runtime
  onSubmit: FakeTurnScript = () => {}
  /** Methods whose next reply is withheld, as a lost acknowledgement is. */
  readonly withhold = new Set<string>()
  /** Methods whose next request is held unread until releaseDelayed, as a frame stuck in transit. */
  readonly delay = new Set<string>()
  /** Methods whose next call takes effect and then answers with an internal error. */
  readonly failAfterEffect = new Set<string>()
  /** While set, events are recorded for replay but reach no socket, as frames lost in a crash. */
  muted = false
  private readonly sessions = new Map<string, FakeSession>()
  private readonly delayed: (() => void)[] = []
  private readonly tickets = new Set<string>()
  /** Every ticket ever issued, so a test can prove none leaked into state or diagnostics. */
  readonly issuedTickets: string[] = []
  private readonly sockets = new Map<number, WebSocket>()
  private nextConnection = 1
  private http: Server | null = null
  private wss: WebSocketServer | null = null
  port = 0

  async listen(): Promise<this> {
    const http = createServer()
    const wss = new WebSocketServer({
      noServer: true,
      handleProtocols: (protocols) =>
        protocols.has('hermes-gateway-v1') ? 'hermes-gateway-v1' : false
    })
    http.on('upgrade', (request, socket, head) => {
      const offered = String(request.headers['sec-websocket-protocol'] ?? '')
        .split(',')
        .map((value) => value.trim())
      const ticket = offered.find((value) => value.startsWith('hermes-gateway-ticket.'))?.slice(22)
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (
        url.pathname !== '/api/ws' ||
        url.searchParams.get('native_dial') !== '1' ||
        !ticket ||
        !this.tickets.delete(ticket)
      ) {
        socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
        return
      }
      wss.handleUpgrade(request, socket, head, (ws) => this.accept(ws))
    })
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    this.http = http
    this.wss = wss
    const address = http.address()
    this.port = typeof address === 'object' && address ? address.port : 0
    return this
  }

  get websocketUrl(): string {
    return `ws://127.0.0.1:${this.port}/api/ws`
  }

  async close(): Promise<void> {
    for (const socket of this.sockets.values()) {
      socket.terminate()
    }
    this.wss?.close()
    await new Promise<void>((resolve) => (this.http ? this.http.close(() => resolve()) : resolve()))
  }

  issueTicket(): MercurySessionTicket {
    const ticket = randomUUID()
    this.tickets.add(ticket)
    this.issuedTickets.push(ticket)
    return {
      ticket,
      instanceId: this.instanceId,
      authorityEpoch: this.authorityEpoch,
      expiresAt: Date.now() + 30_000
    }
  }

  methods(name: string): FakeRequest[] {
    return this.requests.filter((request) => request.method === name)
  }

  session(id: string): FakeSession {
    const session = this.sessions.get(id)
    if (!session) {
      throw new Error(`no fake session ${id}`)
    }
    return session
  }

  sessionIds(): string[] {
    return [...this.sessions.keys()]
  }

  onlySession(): FakeSession {
    const [session] = [...this.sessions.values()]
    if (!session) {
      throw new Error('no fake session')
    }
    return session
  }

  /** Publishes one sequenced event to the session's subscribers and its replay backlog. */
  emit(sessionId: string, type: string, payload: Json, admission?: FakeAdmission): Json {
    const session = this.session(sessionId)
    session.sequence += 1
    const event: Json = {
      type,
      session_id: sessionId,
      seq: session.sequence,
      replay_epoch: session.replayEpoch,
      authority_epoch: this.authorityEpoch,
      execution_generation: admission?.executionGeneration ?? session.generation,
      ...(admission ? { admission_id: admission.admissionId } : {}),
      payload
    }
    session.events.push(event)
    this.deliver(session, event)
    return event
  }

  /** Delivers an already-published event again, as a duplicated frame. */
  redeliver(sessionId: string, event: Json): void {
    this.deliver(this.session(sessionId), event)
  }

  /** Publishes an event the subscriber never receives, as a dropped frame. */
  emitDropped(sessionId: string, type: string, payload: Json, admission?: FakeAdmission): Json {
    const session = this.session(sessionId)
    const subscribers = new Set(session.subscribers)
    session.subscribers.clear()
    const event = this.emit(sessionId, type, payload, admission)
    session.subscribers = subscribers
    return event
  }

  /** Finishes a running admission the way the owner commits it: completion, then the receipt. */
  complete(sessionId: string, admission: FakeAdmission, text: string, status = 'complete'): void {
    admission.status = 'terminal'
    admission.outcome = status
    admission.result = { status, text, partial: false, error: null }
    this.emit(
      sessionId,
      'message.complete',
      { status, text, partial: false, error: null },
      admission
    )
  }

  openApproval(sessionId: string, admission: FakeAdmission): string {
    const promptId = randomUUID()
    const payload = approvalPayload(promptId, admission.executionGeneration)
    this.session(sessionId).prompts.set(promptId, payload)
    this.emit(sessionId, 'approval.request', payload, admission)
    return promptId
  }

  /** The owner restarts: a new instance and authority epoch, every socket and binding gone, every
   *  session's replay epoch new, started work unknown and its prompts dropped. */
  restart(): void {
    for (const socket of this.sockets.values()) {
      socket.terminate()
    }
    this.sockets.clear()
    this.instanceId = `instance-${randomUUID()}`
    this.authorityEpoch += 1
    for (const session of this.sessions.values()) {
      session.replayEpoch = randomUUID()
      session.sequence = 0
      session.events = []
      session.prompts.clear()
      session.binding = null
      session.subscribers.clear()
      for (const admission of session.admissions) {
        if (admission.status === 'started') {
          admission.status = 'unknown'
        }
      }
    }
  }

  /** Drops every connection without restarting the owner. */
  disconnectAll(): void {
    for (const socket of this.sockets.values()) {
      socket.terminate()
    }
  }

  /** A lease over this fake, as the runtime manager hands one out. */
  lease(): FakeLease {
    return new FakeLease(this)
  }

  private accept(ws: WebSocket): void {
    const connection = this.nextConnection++
    this.sockets.set(connection, ws)
    ws.on('close', () => {
      this.sockets.delete(connection)
      for (const session of this.sessions.values()) {
        session.subscribers.delete(connection)
        if (session.binding?.connection === connection) {
          session.binding.state = 'invalidated'
        }
      }
    })
    ws.on('message', (data) => this.handle(connection, ws, String(data)))
    ws.send(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'event',
        params: {
          type: 'gateway.ready',
          payload: this.readyOverride({
            profile_id: this.profileId,
            instance_id: this.instanceId,
            authority_epoch: this.authorityEpoch,
            replay_epoch: randomUUID(),
            session_authority: true,
            heartbeat: true
          })
        }
      })
    )
  }

  private handle(connection: number, ws: WebSocket, text: string): void {
    const frame = readFrame(text)
    this.requests.push({ connection, method: frame.method, params: frame.params })
    if (this.delay.delete(frame.method)) {
      this.delayed.push(() => this.answer(connection, ws, frame))
      return
    }
    this.answer(connection, ws, frame)
  }

  /** Lets every held request reach the owner now, on the connection it came from. */
  releaseDelayed(): void {
    for (const run of this.delayed.splice(0)) {
      run()
    }
  }

  private answer(connection: number, ws: WebSocket, frame: ReturnType<typeof readFrame>): void {
    let reply: Json
    try {
      reply = { result: this.dispatch(connection, frame.method, frame.params) }
      if (this.failAfterEffect.delete(frame.method)) {
        reply = { error: { code: -32603, message: 'persist failed', data: { reason: 'internal' } } }
      }
    } catch (error) {
      reply = {
        error:
          error instanceof FakeRefusal ? error.wire() : { code: -32603, message: String(error) }
      }
    }
    if (this.withhold.delete(frame.method) || ws.readyState !== ws.OPEN) {
      return
    }
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: frame.id, ...reply }))
  }

  private dispatch(connection: number, method: string, params: Json): Json {
    switch (method) {
      case 'gateway.ping':
        return { ok: true }
      case 'runtime.describe':
        return this.describeOverride(fakeDescription(this))
      case 'rpc.discover':
        return {
          implementation: 'hermes-rust',
          methods: this.discoverOverride([...FAKE_DISCOVERED_METHODS])
        }
      case 'session.create':
        return this.create(connection, params)
      case 'session.resume':
        return this.resume(connection, params)
      case 'session.policy.bind':
        return this.bind(connection, params)
      case 'session.policy.revoke':
        return revokeFakePolicy(this.attached(connection, params), params, this)
      case 'prompt.submit':
        return this.submit(connection, params)
      case 'prompt.receipt':
        return receiptOf(this.admission(params), this)
      case 'prompt.cancel': {
        const admission = this.admission(params)
        if (admission.status === 'queued') {
          admission.status = 'terminal'
          admission.outcome = 'cancelled'
        }
        return receiptOf(admission, this)
      }
      case 'session.interrupt': {
        const session = this.attached(connection, params)
        if (params.execution_generation !== session.generation) {
          throw new FakeRefusal(4001, 'stale_generation')
        }
        const running = session.admissions.find((admission) => admission.status === 'started')
        if (running) {
          this.complete(session.id, running, '', 'interrupted')
        }
        return { execution_generation: session.generation, execution_state: 'running' }
      }
      case 'approval.respond':
      case 'clarify.respond': {
        const session = this.attached(connection, params)
        const id = String(params.prompt_id ?? params.request_id)
        const prompt = session.prompts.get(id)
        if (!prompt || prompt.execution_generation !== params.execution_generation) {
          throw new FakeRefusal(4001, 'prompt_stale')
        }
        session.prompts.delete(id)
        this.emit(
          session.id,
          method === 'approval.respond' ? 'approval.settled' : 'clarify.settled',
          {
            prompt_id: id,
            request_id: id,
            status: 'resolved'
          }
        )
        return { ok: true }
      }
      case 'prompt.resolve_unknown': {
        const admission = this.admission(params)
        if (admission.status !== 'unknown') {
          throw new FakeRefusal(4001, 'not_unknown')
        }
        admission.status = 'terminal'
        admission.outcome = 'interrupted'
        admission.result = {
          status: 'interrupted',
          text: '',
          partial: true,
          unknown_execution: true
        }
        return receiptOf(admission, this)
      }
      default:
        throw new FakeRefusal(-32601, 'method_not_found')
    }
  }

  private create(connection: number, params: Json): Json {
    const requestId = String(params.request_id)
    let session = [...this.sessions.values()].find((entry) => entry.requestId === requestId)
    if (!session) {
      session = {
        id: `session-${randomUUID()}`,
        requestId,
        replayEpoch: randomUUID(),
        sequence: 0,
        generation: 0,
        events: [],
        admissions: [],
        prompts: new Map(),
        binding: null,
        subscribers: new Set()
      }
      this.sessions.set(session.id, session)
    }
    session.subscribers.add(connection)
    return {
      session_id: session.id,
      last_sequence: session.sequence,
      replay_epoch: session.replayEpoch
    }
  }

  private resume(connection: number, params: Json): Json {
    const session = this.session(String(params.session_id))
    const cursor = typeof params.last_sequence === 'number' ? params.last_sequence : null
    const replayable =
      cursor !== null && params.replay_epoch === session.replayEpoch && cursor <= session.sequence
    session.subscribers.delete(connection)
    const snapshot: Json = {
      session_id: session.id,
      last_sequence: session.sequence,
      replay_epoch: session.replayEpoch,
      authority_epoch: this.authorityEpoch,
      execution_generation: session.generation,
      prompts: [...session.prompts.values()],
      pending: session.admissions
        .filter((admission) => admission.status !== 'terminal')
        .map((admission) => ({
          ...receiptOf(admission, this),
          submission_id: admission.submissionId
        })),
      ...(cursor !== null && !replayable ? { snapshot_required: true, truncated: true } : {}),
      ...(replayable && cursor < session.sequence ? { replay_from_sequence: cursor } : {})
    }
    const ws = this.sockets.get(connection)
    queueMicrotask(() => {
      if (replayable && ws) {
        for (const event of session.events.filter((entry) => Number(entry.seq) > cursor)) {
          ws.send(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'event',
              params: { ...event, replayed: true }
            })
          )
        }
      }
      session.subscribers.add(connection)
    })
    return snapshot
  }

  private bind(connection: number, params: Json): Json {
    const session = this.session(String(params.session_id))
    const policy = isJson(params.policy) ? params.policy : {}
    if (policy.profile !== this.profileId) {
      throw new FakeRefusal(4001, 'unsupported_profile')
    }
    if (policy.session !== session.id) {
      throw new FakeRefusal(4001, 'policy_session_mismatch')
    }
    if (policy.gateway_generation !== this.authorityEpoch) {
      throw new FakeRefusal(4009, 'stale_generation')
    }
    const binding = fakeBinding(session, connection, policy)
    session.binding = binding
    return {
      extension: 'execution-policy-v1',
      state: 'active',
      reason: null,
      policy_id: policy.policy_id,
      revision: policy.revision,
      profile: this.profileId,
      session: session.id,
      gateway_generation: this.authorityEpoch,
      policy_digest: binding.digest,
      tools: [],
      withheld: [],
      missing: [],
      discovery_errors: []
    }
  }

  private submit(connection: number, params: Json): Json {
    const session = this.attached(connection, params)
    const submissionId = String(params.submission_id)
    const existing = session.admissions.find((admission) => admission.submissionId === submissionId)
    if (existing) {
      if (existing.text !== params.text) {
        throw new FakeRefusal(4001, 'admission_conflict')
      }
      return receiptOf(existing, this)
    }
    if (session.binding?.state !== 'active' || session.binding.connection !== connection) {
      throw new FakeRefusal(4403, session.binding ? 'policy_invalidated' : 'policy_required')
    }
    const busy = session.admissions.some((admission) => admission.status === 'started')
    if (busy && params.queued !== true) {
      throw new FakeRefusal(4009, 'session_busy')
    }
    session.generation += busy ? 0 : 1
    const admission: FakeAdmission = {
      admissionId: randomUUID().replaceAll('-', ''),
      submissionId,
      text: String(params.text),
      status: busy ? 'queued' : 'started',
      outcome: null,
      executionGeneration: session.generation,
      sequence: session.admissions.length + 1,
      result: null
    }
    session.admissions.push(admission)
    const receipt = receiptOf(admission, this)
    if (!busy) {
      queueMicrotask(() => {
        this.emit(session.id, 'message.start', { turn_id: admission.admissionId }, admission)
        const pending = session.admissions.filter((entry) => entry.status !== 'terminal')
        this.emit(session.id, 'session.info', {
          pending: pending.map((entry) => ({
            ...receiptOf(entry, this),
            submission_id: entry.submissionId
          }))
        })
        this.onSubmit({ session: session.id, admission })
      })
    }
    return receipt
  }

  private attached(connection: number, params: Json): FakeSession {
    const session = this.session(String(params.session_id))
    if (!session.subscribers.has(connection)) {
      throw new FakeRefusal(4001, 'not_attached')
    }
    return session
  }

  private admission(params: Json): FakeAdmission {
    const session = this.session(String(params.session_id))
    const admission = session.admissions.find((entry) => entry.admissionId === params.admission_id)
    if (!admission) {
      throw new FakeRefusal(4004, 'not_found')
    }
    return admission
  }

  private deliver(session: FakeSession, event: Json): void {
    if (this.muted) {
      return
    }
    for (const connection of session.subscribers) {
      this.sockets
        .get(connection)
        ?.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: event }))
    }
  }
}
