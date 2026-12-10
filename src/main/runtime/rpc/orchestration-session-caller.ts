/**
 * Resolves an orchestration caller that names itself by the Quirky agent session id in its injected
 * environment. Both dispatchers call this once, before params parse and the unary/streaming split,
 * so it runs ahead of legacy compatibility, receipt lookup and every method. Before parsing, so a
 * session caller need not name itself in a param that requires a caller.
 *
 * The id names the caller; nothing here is a credential. Every agent on this host runs as the same
 * user, so the checks are about getting the identity right, not about keeping anyone out:
 * - Same host only. A paired client, an SSH environment or a WSL shell is another host, where
 *   "same machine, same user" does not hold, so a session claim from one is refused.
 * - The Quirky id, never the provider's: that one rotates on `/clear`.
 * - A live lease: released, mid owner change or unreconciled sessions cannot act.
 * - The session wins over any declared caller: a declared handle must name this same session, and
 *   a structured worker's session id maps to the handle and pane it was minted.
 * - A request with no session id that declares an `quirky_session_id:` caller gets the party it names: a
 *   worker's handle, or a refusal for a chat, whose address alone identifies nobody.
 */
import { agentSessionLeaseAdmitsWriter } from '../../../shared/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session-caller-env'
import {
  QUIRKY_SESSION_ADDRESS_PREFIX,
  isQuirkySessionId,
  parseQuirkySessionAddress
} from '../../../shared/quirky-session-address'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../shared/orchestration-session-caller-codes'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import type { OrchestrationSessionCaller } from '../orchestration/orchestration-caller-identity'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { canonicalQuirkySessionId } from '../orchestration/canonical-quirky-session-id'
import type { OrchestrationDb } from '../orchestration/db'
import {
  resolveDeclaredCallerParty,
  resolveQuirkySessionParty,
  resolveOrchestrationParty
} from '../orchestration/orchestration-party'
import { getWorkstreamWorkerHooks } from '../orchestration/workstream-worker-hooks'
import { lookupQuirkyAgentSession } from '../orchestration/structured-session-mail-address'
import { readAgentSessionRecordStore } from '../orchestration/structured-session-lineage'
import { structuredWorkerHostScope } from '../structured-worker-identity'
import { AgentSessionViewError } from '../../native-chat/agent-session-wire/agent-session-view-error'
import type { RpcRequest } from './core'
import { isBoundaryMutation } from './workstream-boundary-gate'

type CallerParam = 'from' | 'terminal' | 'callerTerminalHandle'

/**
 * Every method that consults caller identity, and the param it names its caller in. This list is
 * the contract: a method that starts reading caller identity is added here with its own test.
 * Methods not listed carry no caller identity for any caller; a session claim on them is still
 * validated, then they run exactly as they do for a terminal caller.
 */
export const ORCHESTRATION_CALLER_PARAM: Readonly<Record<string, CallerParam>> = {
  'orchestration.runCreate': 'from',
  'orchestration.runUse': 'from',
  'orchestration.runCurrent': 'from',
  'orchestration.check': 'terminal',
  'orchestration.send': 'from',
  'orchestration.reply': 'from',
  'orchestration.ask': 'from',
  'orchestration.approvalAnswer': 'from',
  'orchestration.dispatch': 'from',
  'orchestration.gateCreate': 'from',
  'orchestration.gateResolve': 'from',
  'orchestration.gateList': 'from',
  'orchestration.taskCreate': 'callerTerminalHandle',
  'orchestration.taskList': 'callerTerminalHandle',
  'orchestration.taskUpdate': 'callerTerminalHandle',
  'orchestration.workerStart': 'from'
}

/**
 * Methods that act as the calling session but name no party param: `quirky view` writes into the
 * chat it runs in. A session claim on one is resolved like any other, and a refusal reaches the
 * CLI as `session-refused`. With no claim they resolve nothing, and the method refuses itself.
 */
export const SESSION_CALLER_ONLY_METHODS: ReadonlySet<string> = new Set([
  'agentSession.view.open',
  'agentSession.view.update',
  'agentSession.view.patch',
  'agentSession.view.close',
  'agentSession.view.get',
  'agentSession.brainstorm.step',
  'agentSession.brainstorm.status',
  'agentSession.brainstorm.decide',
  'agentSession.brainstorm.reply',
  'agentSession.brainstorm.mock',
  'agentSession.brainstorm.spec',
  'agentMention.send',
  'agentSession.consult.start',
  'agentSession.consult.wait',
  'agentSession.consult.openPoint',
  // the owner calls these too, with no session claim; the lead's CLI calls them with one
  'agentSession.consult.stopPeer',
  'agentSession.consult.roster'
])

/**
 * Methods a session claim only attributes: `quirky ask` places a native chat's card by the session
 * that asked. A claim refused here leaves the request unattributed, so the method falls back to
 * its other identity claims instead of failing.
 */
export const SESSION_ATTRIBUTED_METHODS: ReadonlySet<string> = new Set(['ask.register'])

// An unverified claim must not fall back to sending as the person or reading their receipt.
const SESSION_SEND_RECEIPT_METHODS: ReadonlySet<string> = new Set(['agent.send', 'agent.wait'])

export type OrchestrationRequestRoute = {
  /** Set only by the paired WebSocket route: the request came from another host's client. */
  pairedDeviceId?: string
}

export type ResolvedOrchestrationRequest = {
  /** The request with its declared caller bound to the session and its evidence reduced to it. */
  request: RpcRequest
  caller?: OrchestrationSessionCaller
}

const NO_EFFECTS = { effectsApplied: false } as const

/**
 * Whether this request names its caller by a session id, or declares an `quirky_session_id:` address as its
 * caller. Synchronous, so every other request, terminal callers included, takes no extra async hop.
 */
export function needsOrchestrationCallerResolution(request: RpcRequest): boolean {
  if (
    !request.method.startsWith('orchestration.') &&
    !SESSION_CALLER_ONLY_METHODS.has(request.method) &&
    !SESSION_ATTRIBUTED_METHODS.has(request.method) &&
    !SESSION_SEND_RECEIPT_METHODS.has(request.method)
  ) {
    return false
  }
  return (
    request.orchestrationCompatibilityEvidence?.agentSessionId !== undefined ||
    declaredSessionAddress(request) !== undefined
  )
}

/**
 * Whether a request outside the orchestration methods should still have its session caller
 * resolved, for the workstream boundary alone: a state-changing call whose claimed session
 * orchestrates a workstream. Synchronous and false for every request when no workstream exists.
 */
export function needsBoundaryCallerResolution(request: RpcRequest): boolean {
  const claimed: unknown = request.orchestrationCompatibilityEvidence?.agentSessionId
  return (
    typeof claimed === 'string' &&
    !needsOrchestrationCallerResolution(request) &&
    getWorkstreamWorkerHooks().workstreamForOrchestratorSession(claimed) !== null &&
    isBoundaryMutation(request.method, request.params)
  )
}

function declaredSessionAddress(request: RpcRequest): string | undefined {
  const name = ORCHESTRATION_CALLER_PARAM[request.method]
  const params: unknown = request.params
  if (!name || !params || typeof params !== 'object' || Array.isArray(params)) {
    return undefined
  }
  const values: Record<string, unknown> = { ...params }
  const declared = values[name]
  return typeof declared === 'string' && parseQuirkySessionAddress(declared) ? declared : undefined
}

/** Only for a request `needsOrchestrationCallerResolution` accepts. Throws the refusal, if any. */
export async function resolveOrchestrationSessionCaller(
  runtime: QuirkyRuntimeService,
  request: RpcRequest,
  route: OrchestrationRequestRoute | undefined
): Promise<ResolvedOrchestrationRequest> {
  if (SESSION_ATTRIBUTED_METHODS.has(request.method)) {
    return resolveAttributingSessionClaim(runtime, request, route)
  }
  if (!SESSION_CALLER_ONLY_METHODS.has(request.method)) {
    return resolveSessionClaim(runtime, request, route)
  }
  try {
    return await resolveSessionClaim(runtime, request, route)
  } catch (error) {
    if (error instanceof OrchestrationError) {
      throw new AgentSessionViewError('session-refused', error.message)
    }
    throw error
  }
}

/**
 * The verified caller of a request that claims a workstream agent's session, for the workstream
 * boundary and the workstream methods. Throws the real refusal when the claim does not verify:
 * dropping it would let that agent's call run as an unbounded caller, or as the user.
 * The request itself is left as sent.
 */
export async function resolveBoundaryCaller(
  runtime: QuirkyRuntimeService,
  request: RpcRequest,
  route: OrchestrationRequestRoute | undefined
): Promise<OrchestrationSessionCaller | undefined> {
  return (await resolveSessionClaim(runtime, request, route)).caller
}

async function resolveAttributingSessionClaim(
  runtime: QuirkyRuntimeService,
  request: RpcRequest,
  route: OrchestrationRequestRoute | undefined
): Promise<ResolvedOrchestrationRequest> {
  try {
    return await resolveSessionClaim(runtime, request, route)
  } catch (error) {
    if (!(error instanceof OrchestrationError)) {
      throw error
    }
    const evidence = request.orchestrationCompatibilityEvidence
    return {
      request: {
        ...request,
        orchestrationCompatibilityEvidence: evidence && { ...evidence, agentSessionId: undefined }
      }
    }
  }
}

async function resolveSessionClaim(
  runtime: QuirkyRuntimeService,
  request: RpcRequest,
  route: OrchestrationRequestRoute | undefined
): Promise<ResolvedOrchestrationRequest> {
  const evidence = request.orchestrationCompatibilityEvidence
  if (evidence?.agentSessionId === undefined) {
    return { request: bindDeclaredSessionAddress(runtime.getOrchestrationDb(), request) }
  }
  const claimed: unknown = evidence?.agentSessionId
  if (route?.pairedDeviceId !== undefined) {
    throw hostBoundary(
      'This request reached Quirky from a paired client, and an Quirky session ID identifies a caller only on the host that runs that session.'
    )
  }
  if (evidence?.host) {
    throw hostBoundary(
      `This command ran in ${evidence.host.kind === 'ssh' ? 'an SSH' : 'a WSL'} environment, and an Quirky session ID identifies a caller only on the host that runs that session.`
    )
  }
  if (typeof claimed !== 'string' || !isQuirkySessionId(claimed)) {
    throw new OrchestrationError(
      CODES.unknown,
      'The caller named an ID that is not an Quirky session ID. No effects were applied.',
      NO_EFFECTS
    )
  }
  const sessionId = claimed
  const record = await readSessionRecord(runtime, sessionId)
  assertSessionCanAct(sessionId, record)
  const db = runtime.getOrchestrationDb()
  const caller: OrchestrationSessionCaller = Object.freeze({
    ...resolveQuirkySessionParty(sessionId, db),
    sessionId,
    workspaceId: record.location.workspaceId
  })
  return {
    request: {
      ...request,
      params: bindDeclaredCaller(request.method, request.params, caller, db),
      // Why: the session wins, so any terminal evidence on the same request never attests.
      orchestrationCompatibilityEvidence: { agentSessionId: sessionId }
    },
    caller
  }
}

async function readSessionRecord(
  runtime: QuirkyRuntimeService,
  sessionId: string
): Promise<AgentSessionRecord> {
  let store: ReturnType<typeof readAgentSessionRecordStore>
  try {
    await runtime.ensureStructuredAgentSessionHost()
    store = readAgentSessionRecordStore()
  } catch {
    store = null
  }
  if (!store) {
    throw new OrchestrationError(
      CODES.notLive,
      `Agent session ${sessionId} cannot be verified: this Quirky is not running its agent-session host. No effects were applied.`,
      NO_EFFECTS
    )
  }
  const found = lookupQuirkyAgentSession(store, sessionId)
  if (found.kind === 'found') {
    return found.record
  }
  if (found.kind === 'provider-id') {
    throw new OrchestrationError(
      CODES.providerId,
      `${sessionId} is the provider's own session id, which changes on /clear. This session's Quirky session ID is ${QUIRKY_SESSION_ADDRESS_PREFIX}${found.quirkySessionId}; set ${QUIRKY_AGENT_SESSION_ID_ENV}=${found.quirkySessionId} instead. No effects were applied.`,
      { ...NO_EFFECTS, quirkySessionId: found.quirkySessionId }
    )
  }
  throw new OrchestrationError(
    CODES.unknown,
    `No Quirky agent session ${sessionId} exists on this host. No effects were applied.`,
    NO_EFFECTS
  )
}

function assertSessionCanAct(sessionId: string, record: AgentSessionRecord): void {
  if (!structuredWorkerHostScope(record.location)) {
    throw hostBoundary(
      `Agent session ${sessionId} runs on another host, and an Quirky session ID identifies a caller only on the host that runs that session.`
    )
  }
  if (agentSessionLeaseAdmitsWriter(record.lease)) {
    return
  }
  const { lease } = record
  const reason =
    lease.claimStatus === 'released'
      ? // Why not "ended": a released lease is evicted and wakeable; only a running process may act.
        'is not running right now. A new message or user turn revives it; retry then.'
      : lease.handoffStage !== null
        ? 'is changing owners on this host. Retry when that finishes.'
        : 'has no live owner on this host right now. Retry once it is running.'
  throw new OrchestrationError(
    CODES.notLive,
    `Agent session ${sessionId} ${reason} No effects were applied.`,
    NO_EFFECTS
  )
}

/** A request with no session id that declares an `quirky_session_id:` caller: a worker's is its handle. */
function bindDeclaredSessionAddress(db: OrchestrationDb, request: RpcRequest): RpcRequest {
  const name = ORCHESTRATION_CALLER_PARAM[request.method]
  const declared = declaredSessionAddress(request)
  const params: unknown = request.params
  if (!name || declared === undefined || !params || typeof params !== 'object') {
    return request
  }
  const party = resolveDeclaredCallerParty(declared, db)
  return { ...request, params: { ...params, [name]: party.address } }
}

/** Whether a declared caller names this session: any spelling that resolves to its party. */
function declaredNamesCaller(
  declared: unknown,
  caller: OrchestrationSessionCaller,
  db: OrchestrationDb
): boolean {
  if (typeof declared !== 'string') {
    return false
  }
  if (isQuirkySessionId(declared)) {
    return canonicalQuirkySessionId(declared) === caller.quirkySessionId
  }
  try {
    return resolveOrchestrationParty(declared, db).address === caller.address
  } catch {
    return false
  }
}

/** The declared caller, if any, must name this session; it is then replaced by its address. */
function bindDeclaredCaller(
  method: string,
  params: unknown,
  caller: OrchestrationSessionCaller,
  db: OrchestrationDb
): unknown {
  const name = ORCHESTRATION_CALLER_PARAM[method]
  if (!name || !params || typeof params !== 'object' || Array.isArray(params)) {
    return params
  }
  const values: Record<string, unknown> = { ...params }
  const declared = values[name]
  if (declared !== undefined && !declaredNamesCaller(declared, caller, db)) {
    throw consumerFenced(caller, String(declared))
  }
  // Why: check's restart fallback takes a pane key from the caller; a session has its own or none.
  if (values.terminalPaneKey !== undefined && values.terminalPaneKey !== caller.paneKey) {
    throw consumerFenced(caller, `pane ${String(values.terminalPaneKey)}`)
  }
  values[name] = caller.address
  return values
}

function consumerFenced(caller: OrchestrationSessionCaller, declared: string): OrchestrationError {
  return new OrchestrationError(
    'consumer_fenced',
    `This caller is agent session ${caller.sessionId} and cannot act as ${declared}. No effects were applied.`,
    NO_EFFECTS
  )
}

function hostBoundary(reason: string): OrchestrationError {
  return new OrchestrationError(
    CODES.hostBoundary,
    `${reason} Run the command on that host. No effects were applied.`,
    NO_EFFECTS
  )
}
