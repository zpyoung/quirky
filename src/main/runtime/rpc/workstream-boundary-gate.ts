import { LOCAL_EXECUTION_HOST_ID, toRuntimeExecutionHostId } from '../../../shared/execution-host'
import { classifyMethod } from '../../../shared/public-rpc/method-classification'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/structured-agent-session-projection'
import type { OrchestrationSessionCaller } from '../orchestration/orchestration-caller-identity'
import { getWorkstreamWorkerHooks } from '../orchestration/workstream-worker-hooks'
import { readAgentSessionRecordStore } from '../orchestration/structured-session-lineage'
import { lookupQuirkyAgentSession } from '../orchestration/structured-session-mail-address'
import type { OneOffRunInfo } from '../../../shared/fork-workstreams/workstream-types'
import { isOneOffWorkstream } from '../../../shared/fork-workstreams/one-off-run'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { OrchestrationError } from '../orchestration/orchestration-error'
import { findWorkstreamService } from './methods/fork-workstreams/workstream-rpc-caller'
import { resolveDestructiveForCall } from './destructive-previewers'
import { recordField, resolveTargetWorktreeId } from './public-call-resolvers'
import { resolveAgentSendTarget } from './methods/agent-send-target'

/** A verified workstream orchestrator, whose writes outside its workstream must ask the user. */
export type WorkstreamBoundary = { workstreamId: string }

/** The workspace a boundary mutation acts on, on the host that owns it, and its branch when known. */
export type BoundaryTarget = { hostId: string; worktreeId: string; branch?: string }

const WORKER_START = 'orchestration.workerStart'
const TERMINAL_SEND = 'terminal.send'
// the chat send: its target is a session, not a workspace the params name
const CHAT_SEND = 'agentSession.send'

const ID_SELECTOR_PREFIX = 'id:'

// placements that name no existing worktree: new ones are created, `current` is the caller's own
const WORKER_START_NON_EXISTING_PLACEMENTS: ReadonlySet<string> = new Set([
  'current',
  'new-child',
  'new-top-level'
])

function stringField(value: unknown, key: string): string | undefined {
  const field = recordField(value, key)
  return typeof field === 'string' && field.length > 0 ? field : undefined
}

/** The existing worktree a worker start places its worker in, here or on the `on` host. */
function workerStartExistingSelector(params: unknown): string | undefined {
  const selector = stringField(params, 'worktree')
  return selector === undefined || WORKER_START_NON_EXISTING_PLACEMENTS.has(selector)
    ? undefined
    : selector
}

/**
 * Whether a method changes state, which is what the boundary guards: a public `mutate` spec, any
 * method carrying a destructive category, and the sends the classification calls plain legacy:
 * typing into a terminal, messaging a chat, and starting a worker in an existing worktree.
 * Reads are never gated.
 */
export function isBoundaryMutation(method: string, params: unknown): boolean {
  if (method === 'agent.send') {
    return recordField(params, 'replayOnly') !== true
  }
  if (method === TERMINAL_SEND || method === CHAT_SEND) {
    return true
  }
  if (method === WORKER_START) {
    return workerStartExistingSelector(params) !== undefined
  }
  if (resolveDestructiveForCall(method, params)) {
    return true
  }
  const classification = classifyMethod(method)
  switch (classification?.kind) {
    case 'public':
      return (
        classification.spec.effect === 'mutate' || classification.spec.destructive !== undefined
      )
    case 'legacy-cli':
    case 'unstable':
      return classification.destructive !== undefined
    case 'internal':
    case undefined:
      return false
  }
}

/**
 * The boundary a call is under, or null. Only the verified session caller counts: the
 * self-declared caller hint labels a call and never grants or removes a boundary.
 */
export function workstreamBoundaryFor(
  caller: OrchestrationSessionCaller | undefined,
  method: string,
  params: unknown
): WorkstreamBoundary | null {
  if (!caller || !isBoundaryMutation(method, params)) {
    return null
  }
  return getWorkstreamWorkerHooks().workstreamForOrchestratorSession(caller.sessionId)
}

type BoundaryTargetRuntime = Pick<
  QuirkyRuntimeService,
  | 'showManagedWorktree'
  | 'showTerminalWorkspaceLaunchScope'
  | 'getTerminalWorktreeIdForHandle'
  | 'resolveOrchestrationWorkerServer'
  | 'openAgentSessionRecordStore'
  | 'getExistingOrchestrationDb'
  | 'resolveTerminalAgentSession'
>

function chatSessionWorkspaceId(params: unknown): string | undefined {
  const sessionId = stringField(recordField(params, 'envelope'), 'sessionId')
  const store = sessionId === undefined ? null : readAgentSessionRecordStore()
  if (sessionId === undefined || !store) {
    return undefined
  }
  const found = lookupQuirkyAgentSession(store, sessionId)
  return found.kind === 'found' ? found.record.location.workspaceId : undefined
}

const BRANCH_REF_PREFIX = 'refs/heads/'

/** The checked-out branch of a local git worktree; a folder or an unresolvable id has none. */
async function localBranchOf(
  runtime: BoundaryTargetRuntime,
  worktreeId: string
): Promise<string | undefined> {
  try {
    const { branch } = await runtime.showManagedWorktree(`${ID_SELECTOR_PREFIX}${worktreeId}`)
    if (typeof branch !== 'string' || branch.length === 0) {
      return undefined
    }
    return branch.startsWith(BRANCH_REF_PREFIX) ? branch.slice(BRANCH_REF_PREFIX.length) : branch
  } catch {
    return undefined
  }
}

async function localTarget(
  runtime: BoundaryTargetRuntime,
  worktreeId: string | undefined
): Promise<BoundaryTarget | undefined> {
  if (worktreeId === undefined) {
    return undefined
  }
  const branch = await localBranchOf(runtime, worktreeId)
  return { hostId: LOCAL_EXECUTION_HOST_ID, worktreeId, ...(branch ? { branch } : {}) }
}

/**
 * The worktree an `on` worker start places its worker in. Only an `id:` selector names a remote
 * worktree this host can read; any other selector (a path, a branch) is kept verbatim and
 * matches no member, as does an environment that no longer resolves, so both ask the user.
 */
function remoteWorkerStartTarget(
  runtime: BoundaryTargetRuntime,
  environment: string,
  selector: string
): BoundaryTarget {
  let environmentId = environment
  try {
    environmentId = runtime.resolveOrchestrationWorkerServer(environment).environmentId
  } catch {
    // the raw name stands in, so the host id matches no member
  }
  return {
    hostId: toRuntimeExecutionHostId(environmentId),
    worktreeId: selector.startsWith(ID_SELECTOR_PREFIX)
      ? selector.slice(ID_SELECTOR_PREFIX.length)
      : selector
  }
}

/**
 * The workspace a boundary mutation acts on, or undefined when the params name none that
 * resolves, which leaves the call unchecked. Sends name their target indirectly: a terminal by
 * handle, a chat by session; everything else by the params' own worktree fields. A worker start
 * `on` another host always yields a target, since its worktree cannot be resolved here.
 */
export async function resolveBoundaryTarget(
  runtime: BoundaryTargetRuntime,
  method: string,
  params: unknown
): Promise<BoundaryTarget | undefined> {
  switch (method) {
    case TERMINAL_SEND: {
      const handle = stringField(params, 'terminal')
      return localTarget(
        runtime,
        (handle && runtime.getTerminalWorktreeIdForHandle(handle)) || undefined
      )
    }
    case CHAT_SEND:
      return localTarget(runtime, chatSessionWorkspaceId(params))
    case 'agent.send': {
      const id = stringField(params, 'id')
      return id
        ? localTarget(runtime, (await resolveAgentSendTarget(runtime, id)).worktreeId)
        : undefined
    }
    case WORKER_START: {
      const selector = workerStartExistingSelector(params)
      if (selector === undefined) {
        return undefined
      }
      const environment = stringField(params, 'on')
      return environment === undefined
        ? localTarget(runtime, await resolveTargetWorktreeId(runtime, { worktree: selector }))
        : remoteWorkerStartTarget(runtime, environment, selector)
    }
    default:
      return localTarget(runtime, await resolveTargetWorktreeId(runtime, params))
  }
}

/**
 * Whether the target is outside the boundary's workstream: not its home, a member, or a worktree
 * on its branch base, and not a worker start the user lets its orchestrator make without asking.
 */
export function isOutsideWorkstream(
  boundary: WorkstreamBoundary,
  target: BoundaryTarget,
  method: string
): boolean {
  const hooks = getWorkstreamWorkerHooks()
  if (hooks.isInsideWorkstream(boundary.workstreamId, target)) {
    return false
  }
  return !(
    method === WORKER_START && hooks.approvesWorkerStartWithoutAsking(boundary.workstreamId, target)
  )
}

/**
 * Names one orchestrator request across retries, so a repeat rejoins the approval already open
 * for it. The readiness timeout is left out: changing it does not make a different request.
 */
export function boundaryApprovalRejoinKey(
  caller: OrchestrationSessionCaller,
  method: string,
  params: unknown
): string {
  return JSON.stringify([caller.sessionId, method, canonicalParams(params)])
}

function canonicalParams(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => canonicalParams(entry, depth + 1))
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  const entries = Object.entries(value)
    .filter(([key, entry]) => entry !== undefined && !(depth === 0 && key === 'timeoutMs'))
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => [key, canonicalParams(entry, depth + 1)])
  return Object.fromEntries(entries)
}

export function workstreamBoundaryReason(boundary: WorkstreamBoundary): string {
  return `This workspace is outside workstream ${boundary.workstreamId}, so its orchestrator needs your approval to change it.`
}

/** The orchestrator's own chat pane, where its approval card must render. */
export function orchestratorPaneKey(caller: OrchestrationSessionCaller): string {
  return (
    caller.paneKey ??
    structuredAgentSessionPaneKey(structuredAgentSessionTabId(caller.sessionId), caller.sessionId)
  )
}

/** Where a worker start places its worker: a worktree it would create, or an existing workspace. */
export type OneOffWorkerStartTarget =
  | { kind: 'creates-worktree' }
  | { kind: 'existing'; hostId: string; worktreeId: string }

/**
 * Why a one-off run's orchestrator may not start a worker here, or null when it may. A one-off has
 * exactly one member, so a worker start that would create a worktree or land elsewhere is refused.
 */
export function oneOffWorkerStartRefusal(
  oneOff: OneOffRunInfo,
  target: OneOffWorkerStartTarget
): string | null {
  if (target.kind === 'existing') {
    const keys = new Set<string>([
      target.worktreeId,
      `worktree:${target.worktreeId}`,
      `folder:${target.worktreeId}`
    ])
    if (oneOff.hostId === target.hostId && keys.has(oneOff.workspaceKey)) {
      return null
    }
  }
  return `This one-off run works in a single workspace, so its orchestrator may not create worktrees or start workers elsewhere. Start workers in ${oneOff.workspaceLabel}, the run's own workspace.`
}

function oneOffRunOf(runtime: QuirkyRuntimeService, workstreamId: string): OneOffRunInfo | null {
  const service = findWorkstreamService(runtime)
  if (!service) {
    return null
  }
  try {
    const { workstream } = service.get(workstreamId)
    return isOneOffWorkstream(workstream) ? (workstream.oneOff ?? null) : null
  } catch {
    // an unknown workstream is not a one-off run, so the start proceeds as an ordinary one
    return null
  }
}

/** Refuses a worker start by a one-off run's orchestrator that leaves its member; ordinary workstreams pass. */
export function assertOneOffWorkerStartAllowed(
  runtime: QuirkyRuntimeService,
  workstreamId: string,
  target: OneOffWorkerStartTarget
): void {
  const oneOff = oneOffRunOf(runtime, workstreamId)
  if (!oneOff) {
    return
  }
  const refusal = oneOffWorkerStartRefusal(oneOff, target)
  if (refusal) {
    throw new OrchestrationError('worker_start_refused', refusal)
  }
}

/**
 * Like the sync guard, for a target that needs a lookup (a remote selector). The lookup runs only
 * for a one-off run, so ordinary workstreams pay nothing and start exactly as before.
 */
export async function assertOneOffWorkerStartAllowedResolving(
  runtime: QuirkyRuntimeService,
  workstreamId: string,
  resolveTarget: () => Promise<OneOffWorkerStartTarget>
): Promise<void> {
  if (!oneOffRunOf(runtime, workstreamId)) {
    return
  }
  assertOneOffWorkerStartAllowed(runtime, workstreamId, await resolveTarget())
}
