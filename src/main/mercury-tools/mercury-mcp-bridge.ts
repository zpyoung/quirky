// Quirky's MCP server for its Mercury owners: Streamable HTTP on loopback, one endpoint and bearer
// token per profile and owner instance, written into that profile's `mcp-endpoint.json`. Every
// request must also carry the session, policy digest and capability of a bind Quirky made
// (mcp-session-binding-v1), and every tool call its admitted turn and a single-use call id. What a
// call's arguments say about who it is or what it may do is never read.

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { AvatarGateError } from '../avatar/avatar-gate-contract'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import type { MercuryToolBinding, MercuryToolBindings } from './mercury-tool-bindings'
import type { MercuryBridgeTool } from './mercury-tool-catalog'
import {
  MercuryToolRefusal,
  type MercuryCallOrigin,
  type MercuryToolCaller,
  type MercuryToolRole,
  type MercuryToolScope
} from './mercury-tool-contract'
import type { MercuryToolTurns } from './mercury-tool-turns'

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const
const MAX_BODY_BYTES = 1024 * 1024
const MAX_SESSIONS_PER_ENDPOINT = 64
const CALL_ID = /^[0-9a-f]{32}$/
const ORIGINS: readonly MercuryCallOrigin[] = ['interactive', 'unattended', 'delegated']
const SCOPE_RANK: Record<MercuryToolScope, number> = { none: 0, read: 1, propose: 2 }

/** The mcp-session-binding-v1 headers the bridge requires; an owner that sends fewer gets no tools. */
export const MERCURY_MCP_BINDING_HEADERS = {
  session: 'mercury-session',
  policyDigest: 'mercury-policy-digest',
  capability: 'mercury-session-capability',
  turn: 'mercury-turn',
  call: 'mercury-call',
  origin: 'mercury-call-origin'
} as const

export type MercuryLiveSession = { slot: MercuryProfileSlot; scope: MercuryToolScope }

export type MercuryMcpBridgeDeps = {
  tools: (role: MercuryToolRole) => readonly MercuryBridgeTool[]
  turns: MercuryToolTurns
  bindings: MercuryToolBindings
  /** The chat as its runtime sees it now: null once it is not a running Mercury chat. */
  resolveSession: (chatKey: string) => MercuryLiveSession | null
  slotKey: (slot: MercuryProfileSlot) => string
  log?: (message: string, fields: Record<string, unknown>) => void
}

type Endpoint = {
  id: string
  profileKey: string
  role: MercuryToolRole
  ownerInstanceId: string
  token: Buffer
  sessions: Set<string>
}

type JsonRpcId = string | number

type Bound = MercuryToolBinding & { state: 'provisional' | 'active'; capability: string }

export type MercuryMcpEndpoint = { url: string; token: string }

export class MercuryMcpBridge {
  private server: Server | null = null
  private port = 0
  private readonly endpoints = new Map<string, Endpoint>()
  private readonly byProfile = new Map<string, Endpoint>()

  constructor(private readonly deps: MercuryMcpBridgeDeps) {}

  async start(): Promise<void> {
    if (this.server) {
      return
    }
    const server = createServer((request, response) => {
      void this.handle(request, response).catch((error: unknown) => {
        this.deps.log?.('a Mercury MCP request failed', { error: errorText(error) })
        if (!response.headersSent) {
          response.writeHead(500).end()
        }
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = server.address()
    this.port = typeof address === 'object' && address !== null ? address.port : 0
    server.unref()
    this.server = server
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = null
    this.endpoints.clear()
    this.byProfile.clear()
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  }

  /** The endpoint one profile's owner reaches the bridge on; a new owner instance gets a new token. */
  endpoint(profileKey: string, role: MercuryToolRole, ownerInstanceId: string): MercuryMcpEndpoint {
    if (!this.server) {
      throw new Error('The Mercury tool bridge is not running.')
    }
    let endpoint = this.byProfile.get(profileKey)
    if (
      endpoint === undefined ||
      endpoint.role !== role ||
      endpoint.ownerInstanceId !== ownerInstanceId
    ) {
      if (endpoint) {
        this.endpoints.delete(endpoint.id)
      }
      endpoint = {
        id: randomUUID(),
        profileKey,
        role,
        ownerInstanceId,
        token: randomBytes(32),
        sessions: new Set()
      }
      this.endpoints.set(endpoint.id, endpoint)
      this.byProfile.set(profileKey, endpoint)
    }
    return {
      url: `http://127.0.0.1:${this.port}/mcp/${endpoint.id}`,
      token: endpoint.token.toString('base64url')
    }
  }

  /** Forgets a profile's endpoint: its token, bindings and MCP sessions stop working. */
  revoke(profileKey: string): void {
    const endpoint = this.byProfile.get(profileKey)
    if (endpoint) {
      this.byProfile.delete(profileKey)
      this.endpoints.delete(endpoint.id)
    }
    this.deps.bindings.revokeProfile(profileKey)
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.origin !== undefined || request.headers.host !== `127.0.0.1:${this.port}`) {
      response.writeHead(403).end()
      return
    }
    const id = /^\/mcp\/([0-9a-f-]{36})$/.exec(request.url ?? '')?.[1]
    const endpoint = id === undefined ? undefined : this.endpoints.get(id)
    if (endpoint === undefined || !authorized(request, endpoint.token)) {
      response.writeHead(401, { 'www-authenticate': 'Bearer' }).end()
      return
    }
    const bound = this.bound(request, endpoint)
    if (bound === null) {
      response.writeHead(403).end()
      return
    }
    if (request.method === 'DELETE') {
      endpoint.sessions.delete(header(request, 'mcp-session-id') ?? '')
      response.writeHead(200).end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'POST, DELETE' }).end()
      return
    }
    const body = await readBody(request)
    if (body === null) {
      response.writeHead(413).end()
      return
    }
    let message: unknown
    try {
      message = JSON.parse(body)
    } catch {
      reply(response, 400, rpcError(null, -32700, 'Parse error'))
      return
    }
    if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      reply(response, 400, rpcError(null, -32600, 'Invalid request'))
      return
    }
    const rpcId = readId(message.id)
    if (message.method === 'initialize') {
      this.initialize(endpoint, rpcId, message.params, response)
      return
    }
    const session = header(request, 'mcp-session-id')
    if (session === undefined || !endpoint.sessions.has(session)) {
      reply(response, 404, rpcError(rpcId, -32001, 'Unknown MCP session'))
      return
    }
    if (rpcId === null) {
      response.writeHead(202).end()
      return
    }
    reply(response, 200, await this.dispatch(request, endpoint, bound, rpcId, message))
  }

  /** The binding the request's three session headers name together, on this endpoint's profile. */
  private bound(request: IncomingMessage, endpoint: Endpoint): Bound | null {
    const capability = header(request, MERCURY_MCP_BINDING_HEADERS.capability)
    const session = header(request, MERCURY_MCP_BINDING_HEADERS.session)
    const digest = header(request, MERCURY_MCP_BINDING_HEADERS.policyDigest)
    if (capability === undefined || session === undefined || digest === undefined) {
      return null
    }
    const binding = this.deps.bindings.find(capability, session, digest)
    return binding !== null && binding.profileKey === endpoint.profileKey
      ? { ...binding, capability }
      : null
  }

  private initialize(
    endpoint: Endpoint,
    rpcId: JsonRpcId | null,
    params: unknown,
    response: ServerResponse
  ): void {
    const asked = isRecord(params) ? params.protocolVersion : undefined
    const version = PROTOCOL_VERSIONS.find((entry) => entry === asked) ?? PROTOCOL_VERSIONS[0]
    if (endpoint.sessions.size >= MAX_SESSIONS_PER_ENDPOINT) {
      endpoint.sessions.delete(endpoint.sessions.values().next().value ?? '')
    }
    const session = randomUUID()
    endpoint.sessions.add(session)
    response.setHeader('mcp-session-id', session)
    reply(response, 200, {
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: { name: 'quirky', version: '1.0.0' }
      }
    })
  }

  private async dispatch(
    request: IncomingMessage,
    endpoint: Endpoint,
    bound: Bound,
    rpcId: JsonRpcId,
    message: Record<string, unknown>
  ): Promise<unknown> {
    if (message.method === 'ping') {
      return { jsonrpc: '2.0', id: rpcId, result: {} }
    }
    if (message.method === 'tools/list') {
      const tools = this.served(endpoint, bound).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema
      }))
      return { jsonrpc: '2.0', id: rpcId, result: { tools } }
    }
    if (message.method !== 'tools/call') {
      return rpcError(rpcId, -32601, 'Method not found')
    }
    const params = message.params
    if (!isRecord(params) || typeof params.name !== 'string') {
      return rpcError(rpcId, -32602, 'Invalid params')
    }
    return { jsonrpc: '2.0', id: rpcId, result: await this.call(request, endpoint, bound, params) }
  }

  /** The tools this binding was granted, as the endpoint's role catalog defines them. */
  private served(endpoint: Endpoint, bound: Bound): readonly MercuryBridgeTool[] {
    return this.deps.tools(endpoint.role).filter((tool) => bound.tools.has(tool.name))
  }

  private async call(
    request: IncomingMessage,
    endpoint: Endpoint,
    bound: Bound,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const name = String(params.name)
    try {
      const tool = this.served(endpoint, bound).find((entry) => entry.name === name)
      if (tool === undefined) {
        throw new MercuryToolRefusal('unknown_tool', `${name} is not granted to this chat.`)
      }
      const { unconfirmed, ...caller } = await this.caller(request, endpoint, bound)
      if (caller.scope === 'none' || (tool.kind === 'propose' && caller.scope !== 'propose')) {
        throw new MercuryToolRefusal('scope_refused', `This chat may not use ${name}.`)
      }
      if (tool.kind === 'propose' && caller.origin !== 'interactive') {
        throw unconfirmed
          ? new MercuryToolRefusal(
              'origin_unconfirmed',
              "Quirky didn't record you sending this turn, so it may only read."
            )
          : new MercuryToolRefusal(
              'scope_refused',
              'Only a turn you started may propose a change; this one runs unattended.'
            )
      }
      const args = params.arguments === undefined ? {} : params.arguments
      return toolResult({ ok: true, result: await tool.run(caller, args) })
    } catch (error) {
      const refusal = refusalOf(error)
      this.deps.log?.('a Mercury tool call was refused', {
        tool: name,
        profile: endpoint.profileKey,
        code: refusal.code
      })
      return toolResult({ ok: false, error: refusal })
    }
  }

  private async caller(
    request: IncomingMessage,
    endpoint: Endpoint,
    bound: Bound
  ): Promise<MercuryToolCaller & { unconfirmed: boolean }> {
    if (bound.state !== 'active') {
      throw new MercuryToolRefusal('session_revoked', 'This chat has no proven binding yet.')
    }
    const turnId = header(request, MERCURY_MCP_BINDING_HEADERS.turn)
    const callId = header(request, MERCURY_MCP_BINDING_HEADERS.call)
    const origin = ORIGINS.find(
      (entry) => entry === header(request, MERCURY_MCP_BINDING_HEADERS.origin)
    )
    if (turnId === undefined || callId === undefined || !CALL_ID.test(callId) || !origin) {
      throw new MercuryToolRefusal('no_turn', 'The call names no turn, call id or origin.')
    }
    const turns = this.deps.turns
    if (!(await turns.admitted(bound.chatKey, turnId))) {
      throw new MercuryToolRefusal(
        'no_turn',
        'That turn is not one Quirky dispatched on this chat.'
      )
    }
    const spent = this.deps.bindings.spendCall(bound.capability, turnId, callId, (turn) =>
      turns.isAdmitted(bound.chatKey, turn)
    )
    if (!spent) {
      throw new MercuryToolRefusal('session_revoked', 'That call was already made.')
    }
    const live = this.deps.resolveSession(bound.chatKey)
    if (live === null || this.deps.slotKey(live.slot) !== endpoint.profileKey) {
      throw new MercuryToolRefusal('session_revoked', 'This chat no longer runs on this profile.')
    }
    // the owner's header alone never makes a turn yours; Quirky must have recorded you sending it
    const yours = turns.originOf(bound.chatKey, turnId)?.kind === 'owner'
    const unconfirmed = origin === 'interactive' && !yours
    return {
      role: endpoint.role,
      slot: live.slot,
      profileKey: endpoint.profileKey,
      sessionId: bound.chatKey,
      mercurySessionId: bound.mercurySessionId,
      turnId,
      origin: unconfirmed ? 'unattended' : origin,
      scope: SCOPE_RANK[live.scope] < SCOPE_RANK[bound.scope] ? live.scope : bound.scope,
      unconfirmed
    }
  }
}

function authorized(request: IncomingMessage, token: Buffer): boolean {
  const presented = /^Bearer ([A-Za-z0-9_-]{1,128})$/.exec(header(request, 'authorization') ?? '')
  if (!presented?.[1]) {
    return false
  }
  const candidate = Buffer.from(presented[1], 'base64url')
  return candidate.length === token.length && timingSafeEqual(candidate, token)
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name]
  return typeof value === 'string' ? value : undefined
}

/** The body, or null past the limit; an oversized body is drained, not kept, so the 413 arrives. */
async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size <= MAX_BODY_BYTES) {
      chunks.push(buffer)
    } else if (size > MAX_BODY_BYTES * 8) {
      request.destroy()
      return null
    }
  }
  return size > MAX_BODY_BYTES ? null : Buffer.concat(chunks).toString('utf8')
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

function rpcError(id: JsonRpcId | null, code: number, message: string): unknown {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function readId(value: unknown): JsonRpcId | null {
  return typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))
    ? value
    : null
}

function toolResult(output: unknown): unknown {
  const failed = isRecord(output) && output.ok === false
  return {
    content: [{ type: 'text', text: JSON.stringify(output) }],
    ...(failed ? { isError: true } : {})
  }
}

function refusalOf(error: unknown): { code: string; message: string } & Record<string, unknown> {
  if (error instanceof MercuryToolRefusal) {
    return { ...error.detail, code: error.code, message: error.message }
  }
  if (error instanceof AvatarGateError) {
    return { code: error.code, message: error.message }
  }
  return { code: 'tool_failed', message: errorText(error) }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
