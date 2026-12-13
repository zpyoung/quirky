// One authenticated native WebSocket to a Mercury owner, opened with a one-use private ticket from
// the owner's lease. It speaks only to the exact loopback endpoint the lease names, and it is usable
// only after the owner proves, before any content is sent, that it is the same owner, enforces the
// execution policy and offers every method Quirky depends on.

import WebSocket from 'ws'
import {
  MERCURY_EXECUTION_POLICY_CONTRACT,
  MERCURY_EXECUTION_POLICY_VERSION
} from '../../shared/mercury-runtime'
import type { MercuryOwnerLease } from './mercury-owner-lease'
import { isRecord } from './mercury-owner-control'

const WIRE_PROTOCOL = 'hermes-gateway-v1'
const TICKET_PREFIX = 'hermes-gateway-ticket.'
/** The owner caps frames at 6 MiB; anything larger is not a frame it sent. */
const MAX_FRAME_BYTES = 6 * 1024 * 1024
const OPEN_TIMEOUT_MS = 10_000
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const HEARTBEAT_INTERVAL_MS = 15_000
const HEARTBEAT_TIMEOUT_MS = 10_000
const MAX_PENDING_REQUESTS = 64

export const MERCURY_REQUIRED_CAPABILITIES = [
  'session-authority-v1',
  'event-replay-v1',
  'session-recovery-v1',
  MERCURY_EXECUTION_POLICY_CONTRACT
] as const

export const MERCURY_POLICY_METHODS = [
  'session.policy.bind',
  'session.policy.get',
  'session.policy.revoke'
] as const

export const MERCURY_REQUIRED_METHODS = [
  'gateway.ping',
  'runtime.describe',
  'rpc.discover',
  'session.create',
  'session.resume',
  'session.events.since',
  'session.interrupt',
  'prompt.submit',
  'prompt.receipt',
  'prompt.cancel',
  'prompt.resolve_unknown',
  'approval.respond',
  'clarify.respond',
  ...MERCURY_POLICY_METHODS
] as const

/** Mercury's own scheduler routes, which Quirky never calls. */
export function isMercuryNativeSchedulerMethod(method: string): boolean {
  return method === 'cron' || method.startsWith('cron.')
}

export type MercuryProtocolFailure = 'endpoint' | 'identity' | 'unsupported-host' | 'closed'

/** The owner can't be used: Quirky sent it no content, and won't. */
export class MercuryProtocolError extends Error {
  constructor(
    readonly failure: MercuryProtocolFailure,
    message: string
  ) {
    super(message)
  }
}

/** The owner answered and refused; nothing it refused took effect. */
export class MercuryRpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    readonly reason: string | null,
    readonly data: Record<string, unknown>
  ) {
    super(`Mercury refused ${method}${reason ? ` (${reason})` : ''}.`)
  }
}

/** No answer came. `unsent`: the call never reached the socket, so the owner never saw it;
 *  otherwise it may or may not have taken effect, and is never assumed either way. */
export class MercuryRpcLostError extends Error {
  constructor(
    readonly method: string,
    readonly lost: 'timeout' | 'closed' | 'unsent'
  ) {
    super(`Mercury did not answer ${method} (${lost}).`)
  }
}

export type MercuryEvent = {
  type: string
  sessionId: string | null
  seq: number | null
  replayEpoch: string | null
  admissionId: string | null
  executionGeneration: number | null
  replayed: boolean
  payload: Record<string, unknown>
}

/** What an owner offers beyond what Quirky requires, and what its build refuses outright. */
export type MercuryOwnerOffers = {
  capabilities: ReadonlySet<string>
  methods: ReadonlySet<string>
  /** `runtime.describe.build.unsupported_capabilities` of a managed build. */
  refused: ReadonlySet<string>
}

export type MercuryOwnerDescription = {
  profileId: string
  instanceId: string
  authorityEpoch: number
  /** The process-level replay epoch from gateway.ready; per-session epochs are separate. */
  gatewayReplayEpoch: string | null
}

type Pending = {
  method: string
  resolve: (value: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export type MercuryConnectionOptions = {
  requestTimeoutMs?: number
  heartbeatIntervalMs?: number
  openTimeoutMs?: number
}

/** The fork extension that names the session, policy, turn and call on every profile MCP request. */
export const MERCURY_MCP_SESSION_BINDING = 'mcp-session-binding-v1'

export class MercuryNativeConnection {
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readonly eventListeners = new Set<(event: MercuryEvent) => void>()
  private readonly closeListeners = new Set<(reason: string) => void>()
  private heartbeat: ReturnType<typeof setInterval> | null = null
  private closedReason: string | null = null
  private bindsMcpSessions = false
  private offered: MercuryOwnerOffers = {
    capabilities: new Set(),
    methods: new Set(),
    refused: new Set()
  }

  private constructor(
    private readonly socket: WebSocket,
    readonly owner: MercuryOwnerDescription,
    private readonly options: Required<MercuryConnectionOptions>
  ) {}

  /** Whether this owner binds an authenticated MCP session to each policy, as Quirky's tools need. */
  get supportsMcpSessionBinding(): boolean {
    return this.bindsMcpSessions
  }

  get closed(): boolean {
    return this.closedReason !== null
  }

  /** What the owner said it offers when it qualified, so optional contracts are asked, not assumed. */
  get offers(): MercuryOwnerOffers {
    return this.offered
  }

  /** Opens and qualifies a connection to the owner behind `lease`; it is closed again on any
   *  failure, before Quirky sends the owner anything but discovery calls. */
  static async open(
    lease: MercuryOwnerLease,
    options: MercuryConnectionOptions = {}
  ): Promise<MercuryNativeConnection> {
    const resolved: Required<MercuryConnectionOptions> = {
      requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      heartbeatIntervalMs: options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS,
      openTimeoutMs: options.openTimeoutMs ?? OPEN_TIMEOUT_MS
    }
    const endpoint = exactLoopbackSocket(lease.websocketUrl)
    const ticket = await lease.mintPrivateTicket()
    if (
      ticket.instanceId !== lease.instanceId ||
      ticket.authorityEpoch !== lease.authorityEpoch ||
      ticket.expiresAt <= Date.now()
    ) {
      throw new MercuryProtocolError('identity', 'Mercury issued a ticket for another owner.')
    }
    const socket = new WebSocket(
      `${endpoint}?native_dial=1`,
      [WIRE_PROTOCOL, `${TICKET_PREFIX}${ticket.ticket}`],
      {
        maxPayload: MAX_FRAME_BYTES,
        perMessageDeflate: false,
        handshakeTimeout: resolved.openTimeoutMs,
        followRedirects: false
      }
    )
    let ready: Record<string, unknown>
    const backlog: string[] = []
    try {
      ready = await awaitReady(socket, resolved.openTimeoutMs, backlog)
    } catch (error) {
      discard(socket)
      throw error
    }
    const owner: MercuryOwnerDescription = {
      profileId: lease.profileId,
      instanceId: lease.instanceId,
      authorityEpoch: lease.authorityEpoch,
      gatewayReplayEpoch: typeof ready.replay_epoch === 'string' ? ready.replay_epoch : null
    }
    if (
      ready.profile_id !== lease.profileId ||
      ready.instance_id !== lease.instanceId ||
      ready.authority_epoch !== lease.authorityEpoch ||
      ready.session_authority !== true
    ) {
      discard(socket)
      throw new MercuryProtocolError(
        'identity',
        'Mercury announced a different owner on the private connection.'
      )
    }
    const connection = new MercuryNativeConnection(socket, owner, resolved)
    connection.listen(backlog)
    try {
      await connection.qualify()
    } catch (error) {
      connection.close('unqualified')
      throw error instanceof MercuryRpcError || error instanceof MercuryRpcLostError
        ? new MercuryProtocolError(
            'unsupported-host',
            `Mercury could not describe itself: ${error.message}`
          )
        : error
    }
    connection.startHeartbeat()
    return connection
  }

  /** A JSON-RPC call; it resolves with the result, throws MercuryRpcError on a refusal and
   *  MercuryRpcLostError when no answer comes. */
  request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = this.options.requestTimeoutMs
  ): Promise<Record<string, unknown>> {
    if (isMercuryNativeSchedulerMethod(method)) {
      // Quirky is the only scheduler for its Avatar and Bots; Mercury's cron never gets their work
      return Promise.reject(new MercuryRpcError(method, -32601, 'scheduler_owned_by_quirky', {}))
    }
    if (this.closedReason !== null || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new MercuryRpcLostError(method, 'unsent'))
    }
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      return Promise.reject(new MercuryRpcError(method, -1, 'client_busy', {}))
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new MercuryRpcLostError(method, 'timeout'))
      }, timeoutMs)
      this.pending.set(id, { method, resolve, reject, timer })
      this.socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), (error) => {
        if (error) {
          this.settle(id, new MercuryRpcLostError(method, 'closed'))
        }
      })
    })
  }

  onEvent(listener: (event: MercuryEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  /** Called once, when the socket closes for any reason; bindings made on it are gone then. */
  onClose(listener: (reason: string) => void): () => void {
    if (this.closedReason !== null) {
      const reason = this.closedReason
      queueMicrotask(() => listener(reason))
      return () => {}
    }
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  close(reason = 'closed'): void {
    if (this.closedReason !== null) {
      return
    }
    this.finish(reason)
    try {
      this.socket.close(1000)
    } catch {
      discard(this.socket)
    }
  }

  private async qualify(): Promise<void> {
    const described = await this.request('runtime.describe', {})
    const authorization = described.authorization
    const capabilities = Array.isArray(described.capabilities) ? described.capabilities : []
    if (
      described.profile_id !== this.owner.profileId ||
      described.instance_id !== this.owner.instanceId ||
      described.authority_epoch !== this.owner.authorityEpoch
    ) {
      throw new MercuryProtocolError('identity', 'Mercury described a different owner.')
    }
    const missingCapability = MERCURY_REQUIRED_CAPABILITIES.find(
      (capability) => !capabilities.includes(capability)
    )
    if (missingCapability) {
      throw new MercuryProtocolError(
        'unsupported-host',
        `This Mercury owner lacks ${missingCapability}, which Quirky requires.`
      )
    }
    const policyMethods = isRecord(authorization) ? authorization.methods : null
    const versions = isRecord(authorization) ? authorization.supported_versions : null
    if (
      !isRecord(authorization) ||
      authorization.contract !== MERCURY_EXECUTION_POLICY_CONTRACT ||
      authorization.required !== true ||
      !Array.isArray(versions) ||
      !versions.includes(MERCURY_EXECUTION_POLICY_VERSION) ||
      !Array.isArray(policyMethods) ||
      MERCURY_POLICY_METHODS.some((method) => !policyMethods.includes(method))
    ) {
      throw new MercuryProtocolError(
        'unsupported-host',
        'This Mercury owner does not enforce the required execution policy.'
      )
    }
    const binding = described.mcp_session_binding
    this.bindsMcpSessions =
      capabilities.includes(MERCURY_MCP_SESSION_BINDING) &&
      isRecord(binding) &&
      binding.contract === MERCURY_MCP_SESSION_BINDING &&
      Array.isArray(binding.versions) &&
      binding.versions.includes(1)
    const discovered = await this.request('rpc.discover', {})
    const methods = Array.isArray(discovered.methods) ? discovered.methods : []
    const missingMethod = MERCURY_REQUIRED_METHODS.find((method) => !methods.includes(method))
    if (missingMethod) {
      throw new MercuryProtocolError(
        'unsupported-host',
        `This Mercury owner does not offer ${missingMethod} to Quirky.`
      )
    }
    const build = isRecord(described.build) ? described.build : {}
    const refused = Array.isArray(build.unsupported_capabilities)
      ? build.unsupported_capabilities
      : []
    this.offered = {
      capabilities: new Set(capabilities.filter((entry) => typeof entry === 'string')),
      methods: new Set(methods.filter((entry) => typeof entry === 'string')),
      refused: new Set(refused.filter((entry) => typeof entry === 'string'))
    }
  }

  private listen(backlog: string[]): void {
    this.socket.removeAllListeners('message')
    this.socket.on('message', (data, isBinary) => {
      if (isBinary) {
        this.close('binary-frame')
        return
      }
      this.onFrame(String(data))
    })
    this.socket.on('close', (code) => this.finish(`socket-closed:${code}`))
    this.socket.on('error', () => this.finish('socket-error'))
    for (const text of backlog.splice(0)) {
      this.onFrame(text)
    }
  }

  private onFrame(text: string): void {
    const frame = parseJson(text)
    if (!isRecord(frame)) {
      return
    }
    if (typeof frame.id === 'number' && this.pending.has(frame.id)) {
      const error = frame.error
      if (isRecord(error)) {
        const pending = this.pending.get(frame.id)
        const data = isRecord(error.data) ? error.data : {}
        this.settle(
          frame.id,
          new MercuryRpcError(
            pending?.method ?? 'request',
            typeof error.code === 'number' ? error.code : -1,
            typeof data.reason === 'string' ? data.reason : null,
            data
          )
        )
      } else {
        this.settle(frame.id, isRecord(frame.result) ? frame.result : {})
      }
      return
    }
    if (frame.method === 'event' && isRecord(frame.params)) {
      const event = readEvent(frame.params)
      if (event) {
        for (const listener of Array.from(this.eventListeners)) {
          listener(event)
        }
      }
    }
  }

  private startHeartbeat(): void {
    this.heartbeat = setInterval(() => {
      this.request('gateway.ping', {}, HEARTBEAT_TIMEOUT_MS).catch((error: unknown) => {
        if (error instanceof MercuryRpcLostError) {
          this.close('heartbeat-lost')
        }
      })
    }, this.options.heartbeatIntervalMs)
    this.heartbeat.unref()
  }

  private settle(id: number, outcome: Record<string, unknown> | Error): void {
    const pending = this.pending.get(id)
    if (!pending) {
      return
    }
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (outcome instanceof Error) {
      pending.reject(outcome)
    } else {
      pending.resolve(outcome)
    }
  }

  private finish(reason: string): void {
    if (this.closedReason !== null) {
      return
    }
    this.closedReason = reason
    if (this.heartbeat) {
      clearInterval(this.heartbeat)
      this.heartbeat = null
    }
    for (const [id, pending] of Array.from(this.pending)) {
      this.settle(id, new MercuryRpcLostError(pending.method, 'closed'))
    }
    const listeners = [...this.closeListeners]
    this.closeListeners.clear()
    this.eventListeners.clear()
    for (const listener of listeners) {
      listener(reason)
    }
  }
}

/** Only `ws://127.0.0.1:<port>/api/ws`, with nothing else in the URL, is a Mercury owner socket. */
export function exactLoopbackSocket(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new MercuryProtocolError('endpoint', 'Mercury named no private loopback socket.')
  }
  if (
    parsed.protocol !== 'ws:' ||
    parsed.hostname !== '127.0.0.1' ||
    !/^[1-9][0-9]{0,4}$/.test(parsed.port) ||
    Number(parsed.port) > 65_535 ||
    parsed.pathname !== '/api/ws' ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    url !== `ws://127.0.0.1:${parsed.port}/api/ws`
  ) {
    throw new MercuryProtocolError('endpoint', 'Mercury named no private loopback socket.')
  }
  return url
}

function readEvent(params: Record<string, unknown>): MercuryEvent | null {
  if (typeof params.type !== 'string' || params.type.length === 0 || params.type.length > 128) {
    return null
  }
  return {
    type: params.type,
    sessionId: typeof params.session_id === 'string' ? params.session_id : null,
    seq: Number.isSafeInteger(params.seq) ? Number(params.seq) : null,
    replayEpoch: typeof params.replay_epoch === 'string' ? params.replay_epoch : null,
    admissionId: typeof params.admission_id === 'string' ? params.admission_id : null,
    executionGeneration: Number.isSafeInteger(params.execution_generation)
      ? Number(params.execution_generation)
      : null,
    replayed: params.replayed === true,
    payload: isRecord(params.payload) ? params.payload : {}
  }
}

/** Resolves with gateway.ready; frames after it, before the connection listens, go to `backlog`. */
function awaitReady(
  socket: WebSocket,
  timeoutMs: number,
  backlog: string[]
): Promise<Record<string, unknown>> {
  let announced = false
  return new Promise((resolve, reject) => {
    const fail = (failure: MercuryProtocolFailure, message: string): void => {
      clearTimeout(timer)
      socket.removeAllListeners('message')
      reject(new MercuryProtocolError(failure, message))
    }
    const timer = setTimeout(
      () => fail('closed', 'Mercury did not open the private connection in time.'),
      timeoutMs
    )
    socket.once('error', () => fail('closed', 'Mercury refused the private connection.'))
    socket.once('close', () => fail('closed', 'Mercury closed the private connection.'))
    socket.once('open', () => {
      if (socket.protocol !== WIRE_PROTOCOL) {
        fail('unsupported-host', 'Mercury did not select the native gateway protocol.')
      }
    })
    socket.on('message', (data) => {
      if (announced) {
        backlog.push(String(data))
        return
      }
      const frame = parseJson(String(data))
      if (!isRecord(frame) || frame.method !== 'event' || !isRecord(frame.params)) {
        return
      }
      if (frame.params.type !== 'gateway.ready') {
        fail('unsupported-host', 'Mercury sent something before announcing itself.')
        return
      }
      announced = true
      clearTimeout(timer)
      socket.removeAllListeners('error')
      socket.removeAllListeners('close')
      const payload = frame.params.payload
      resolve(isRecord(payload) ? payload : frame.params)
    })
  })
}

function discard(socket: WebSocket): void {
  socket.removeAllListeners()
  socket.on('error', () => {})
  socket.terminate()
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
