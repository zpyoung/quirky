import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'
import { AcpRpcError } from './acp-errors'
import { callAcpSession, readAcpResult, settleAcpSessionCall } from './acp-response-settlement'
import { AcpJsonRpcPeer, type AcpPeerOptions, type AcpRequestContext } from './acp-json-rpc-peer'
import {
  answerAcpPermission,
  readAcpPermissionRequest,
  type AcpPermissionHandler
} from './acp-permission-requests'
import { readAcpSessionEvent, type AcpSessionEvent } from './acp-session-events'
import { setupAcpSession } from './acp-session-setup'
import type { AcpSessionStarted, AcpSessionStartOptions } from './acp-session-setup'
export type { AcpSessionStarted, AcpSessionStartOptions } from './acp-session-setup'
export type { AcpSessionEvent } from './acp-session-events'
import {
  ACP_PROTOCOL_VERSION,
  InitializeResponseSchema,
  AuthenticateResponseSchema,
  PromptResponseSchema,
  SetSessionModeResponseSchema,
  SetSessionModelResponseSchema,
  SetSessionConfigOptionResponseSchema,
  SessionIdSchema,
  type InitializeRequest,
  type InitializeResponse,
  type AuthenticateResponse,
  type CancelNotification,
  type PromptRequest,
  type PromptResponse,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
  type SetSessionModelRequest,
  type SetSessionModelResponse
} from './generated/acp-protocol.generated'

const ForkSessionResponseSchema = z.looseObject({ sessionId: SessionIdSchema })
const ListSessionsResponseSchema = z.object({
  sessions: z.array(z.object({ sessionId: SessionIdSchema, cwd: z.string() })),
  nextCursor: z.string().nullish()
})

type Meta = PromptRequest['_meta']
const withMeta = (meta: Meta): { _meta?: Meta } => (meta ? { _meta: meta } : {})

function unsupportedProtocolVersion(version: number): AcpRpcError | undefined {
  return version === ACP_PROTOCOL_VERSION
    ? undefined
    : new AcpRpcError(-32602, `Unsupported ACP protocol version: ${version}`)
}

export type AcpSessionRuntimeOptions = {
  clientInfo?: InitializeRequest['clientInfo']
  clientCapabilities?: InitializeRequest['clientCapabilities']
  peer?: AcpPeerOptions
  onPermission?: AcpPermissionHandler
  /** Agent requests other than permissions. The handler owns its request: once `context.signal`
   *  aborts, send the agent's own cancelled reply, finish an answer already in progress, or throw
   *  (-32800). The runtime never answers for it; a request left unanswered ends at `close()`. */
  onRequest?: (method: string, params: unknown, context: AcpRequestContext) => unknown
  /** Agent notifications other than `session/update` (protocol extensions), delivered
   *  synchronously in arrival order with the `subscribe` events. */
  onExtensionNotification?: (method: string, params: unknown) => void
  onDiagnostic?: (message: string) => void
  onClose?: (error: Error) => void
  /** A stdout line that is not a protocol message. */
  onOtherLine?: (line: string, cut?: boolean) => void
  /** Authentication answers, published synchronously as responses are accepted. */
  onAuthAnswered?: (signedIn: boolean) => void
}

/** Stream-level protocol seam; production agents use createAcpAgentConnection. */
export class AcpSessionRuntime {
  private readonly peer: AcpJsonRpcPeer
  private readonly listeners = new Set<(event: AcpSessionEvent) => void>()
  private initialized?: Promise<InitializeResponse>
  private starting?: Promise<AcpSessionStarted>
  private started?: AcpSessionStarted
  private activePrompt?: Promise<PromptResponse>
  private reportedUpdateAnomaly = false

  constructor(
    input: Readable,
    output: Writable,
    private readonly options: AcpSessionRuntimeOptions = {}
  ) {
    this.peer = new AcpJsonRpcPeer(
      input,
      output,
      {
        onRequest: (method, params, context) => this.handleRequest(method, params, context),
        onNotification: (method, params) => this.handleNotification(method, params),
        onDiagnostic: options.onDiagnostic,
        onClose: options.onClose,
        onOtherLine: options.onOtherLine
      },
      options.peer
    )
  }

  get closed(): boolean {
    return this.peer.closed
  }

  subscribe(listener: (event: AcpSessionEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  initialize(): Promise<InitializeResponse> {
    this.initialized ??= this.call(
      'initialize',
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          ...this.options.clientCapabilities,
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false
        },
        ...(this.options.clientInfo === undefined ? {} : { clientInfo: this.options.clientInfo })
      } satisfies InitializeRequest,
      InitializeResponseSchema
    )
      .then((response) => {
        const error = unsupportedProtocolVersion(response.protocolVersion)
        if (error) {
          this.peer.close(error)
          throw error
        }
        return response
      })
      .catch((error) => {
        this.initialized = undefined
        throw error
      })
    return this.initialized
  }

  /** Bind a fresh runtime before feeding output from the kept child. */
  adoptKeptSession({
    initialized,
    sessionId,
    lastRequestId,
    promptRequestId
  }: {
    initialized: unknown
    sessionId: string
    lastRequestId: number
    promptRequestId?: number
  }): Promise<PromptResponse> | undefined {
    if (this.initialized || this.starting || this.started) {
      throw new Error('ACP runtime has already started initialization')
    }
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new Error('Invalid kept ACP session ID')
    }
    const cached = readAcpResult('initialize', initialized, InitializeResponseSchema)
    const error = unsupportedProtocolVersion(cached.protocolVersion)
    if (error) {
      throw error
    }
    const prompt = this.peer.adoptRequests(
      lastRequestId,
      promptRequestId === undefined
        ? undefined
        : {
            id: promptRequestId,
            method: 'session/prompt',
            settle: settleAcpSessionCall(
              'session/prompt',
              PromptResponseSchema,
              this.options.onAuthAnswered
            )
          }
    )
    this.initialized = Promise.resolve(cached)
    this.started = { kind: 'resume', sessionId, response: {} }
    return prompt && this.trackPrompt(prompt)
  }

  async authenticate(methodId: string): Promise<AuthenticateResponse> {
    await this.initialize()
    return this.call('authenticate', { methodId }, AuthenticateResponseSchema)
  }

  /** A vendor extension method, answered as the agent sent it. Core methods have typed calls here,
   *  so a session-free caller can never create or touch a session through this. */
  async requestSessionFreeExtension(method: string, params: unknown): Promise<unknown> {
    if (!method.includes('/') || method.startsWith('session/')) {
      throw new Error(`Not an ACP extension method: ${method}`)
    }
    await this.initialize()
    return this.peer.request(method, params, { timeoutMs: null })
  }

  async listSessions(cursor?: string) {
    return this.call('session/list', cursor ? { cursor } : {}, ListSessionsResponseSchema)
  }

  /** Copies saved session `sessionId` into a new one the agent saves (`session/fork`) and answers
   *  its id; this connection starts no session of its own. Ask only an agent that advertises it. */
  async forkSession(sessionId: string, cwd: string): Promise<string> {
    const params = { sessionId, cwd, mcpServers: [] }
    return (await this.call('session/fork', params, ForkSessionResponseSchema)).sessionId
  }

  /** Deletes saved session `sessionId` (`session/delete`). Ask only an agent that advertises it. */
  deleteSession = (sessionId: string) => this.call('session/delete', { sessionId }, z.unknown())

  start(options: AcpSessionStartOptions): Promise<AcpSessionStarted> {
    if (this.started) {
      return Promise.resolve(this.started)
    }
    this.starting ??= this.initialize()
      .then((initialized) =>
        setupAcpSession(initialized, options, (method, params, schema) =>
          this.call(method, params, schema)
        )
      )
      .then((started) => {
        this.started = started
        return started
      })
      .catch((error) => {
        this.starting = undefined
        throw error
      })
    return this.starting
  }

  async prompt(prompt: PromptRequest['prompt'], meta?: Meta): Promise<PromptResponse> {
    if (this.activePrompt) {
      throw new Error('ACP prompt already in progress')
    }
    const params: PromptRequest = { sessionId: this.sessionId(), prompt, ...withMeta(meta) }
    return this.trackPrompt(this.call('session/prompt', params, PromptResponseSchema))
  }

  /** Stop and steering share this notification; the adapter owns their completion policy. */
  cancel(options: { meta?: CancelNotification['_meta'] } = {}): Promise<void> {
    if (!this.started) {
      return Promise.reject(new Error('ACP session has not started'))
    }
    const params: CancelNotification = {
      sessionId: this.started.sessionId,
      ...withMeta(options.meta)
    }
    return this.peer.notify('session/cancel', params)
  }

  async setMode(modeId: string, meta?: Meta): Promise<SetSessionModeResponse> {
    const params: SetSessionModeRequest = { sessionId: this.sessionId(), modeId, ...withMeta(meta) }
    return this.call('session/set_mode', params, SetSessionModeResponseSchema)
  }

  /** Dialect-owned control requests share this session's transport and bounded lifetime. */
  requestExtension(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    this.sessionId()
    if (!method.startsWith('_')) {
      throw new Error('ACP extension methods require an underscore')
    }
    return this.peer.request(method, params, { timeoutMs })
  }
  async setModel(modelId: string, meta?: Meta): Promise<SetSessionModelResponse> {
    const params: SetSessionModelRequest = {
      sessionId: this.sessionId(),
      modelId,
      ...withMeta(meta)
    }
    return this.call('session/set_model', params, SetSessionModelResponseSchema)
  }
  async setConfigOption(
    configId: SetSessionConfigOptionRequest['configId'],
    value: SetSessionConfigOptionRequest['value'],
    meta?: Meta
  ): Promise<SetSessionConfigOptionResponse> {
    const sessionId = this.sessionId()
    const request =
      typeof value === 'boolean'
        ? ({
            configId,
            value,
            sessionId,
            type: 'boolean',
            ...withMeta(meta)
          } satisfies SetSessionConfigOptionRequest)
        : ({
            configId,
            value,
            sessionId,
            ...withMeta(meta)
          } satisfies SetSessionConfigOptionRequest)
    return this.call('session/set_config_option', request, SetSessionConfigOptionResponseSchema)
  }

  close(error?: Error): void {
    this.peer.close(error)
    this.listeners.clear()
  }

  protected drainNotifications(error?: Error): void {
    this.peer.drainNotifications(error)
  }

  private sessionId(): string {
    if (!this.started) {
      throw new Error('ACP session has not started')
    }
    return this.started.sessionId
  }

  private trackPrompt(response: Promise<PromptResponse>): Promise<PromptResponse> {
    this.activePrompt = response
    const clear = (): void => {
      this.activePrompt = undefined
    }
    // A replayed error can arrive before the adapter awaits it; return the original promise.
    void response.then(clear, clear)
    return response
  }

  private call<T>(method: string, params: unknown, schema: z.ZodType<T>): Promise<T> {
    return callAcpSession(this.peer, method, params, schema, this.options.onAuthAnswered)
  }

  private handleRequest(method: string, params: unknown, context: AcpRequestContext): unknown {
    if (method !== 'session/request_permission') {
      if (!this.options.onRequest) {
        throw new AcpRpcError(-32601, `Unknown ACP client method: ${method}`)
      }
      return this.options.onRequest(method, params, context)
    }
    const diagnose = (message: string): void => this.diagnose(message)
    const request = readAcpPermissionRequest(params, diagnose)
    if (!request) {
      throw new AcpRpcError(-32602, 'Invalid ACP permission request')
    }
    // Whether a turn the agent began itself may ask is the caller's call; the runtime cannot see it.
    if (request.sessionId !== this.started?.sessionId) {
      return { outcome: { outcome: 'cancelled' } }
    }
    return answerAcpPermission(request, context, this.options.onPermission, diagnose)
  }

  private diagnose(message: string): void {
    try {
      this.options.onDiagnostic?.(message)
    } catch {
      /* Diagnostics cannot prevent event delivery. */
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== 'session/update') {
      try {
        this.options.onExtensionNotification?.(method, params)
      } catch (error) {
        this.diagnose(`ACP extension listener failed: ${String(error)}`)
      }
      return
    }
    const event = readAcpSessionEvent(params)
    if (!event) {
      this.diagnose('Ignored invalid ACP session update envelope')
      return
    }
    if (event.kind === 'unrecognized' && !this.reportedUpdateAnomaly) {
      this.reportedUpdateAnomaly = true
      this.diagnose('Forwarded unrecognized ACP session update')
    }
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        this.diagnose(`ACP event listener failed: ${String(error)}`)
      }
    }
  }
}
