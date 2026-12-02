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
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { resolveDestructiveForCall } from './destructive-previewers'
import { recordField, resolveTargetWorktreeId } from './public-call-resolvers'

/** A verified workstream orchestrator, whose writes outside its workstream must ask the user. */
export type WorkstreamBoundary = { workstreamId: string }

/** The workspace a boundary mutation acts on, on the host that owns it. */
export type BoundaryTarget = { hostId: string; worktreeId: string }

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
  | 'showTerminalWorkspaceLaunchScope'
  | 'getTerminalWorktreeIdForHandle'
  | 'resolveOrchestrationWorkerServer'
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

function localTarget(worktreeId: string | undefined): BoundaryTarget | undefined {
  return worktreeId === undefined ? undefined : { hostId: LOCAL_EXECUTION_HOST_ID, worktreeId }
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
      return localTarget((handle && runtime.getTerminalWorktreeIdForHandle(handle)) || undefined)
    }
    case CHAT_SEND:
      return localTarget(chatSessionWorkspaceId(params))
    case WORKER_START: {
      const selector = workerStartExistingSelector(params)
      if (selector === undefined) {
        return undefined
      }
      const environment = stringField(params, 'on')
      return environment === undefined
        ? localTarget(await resolveTargetWorktreeId(runtime, { worktree: selector }))
        : remoteWorkerStartTarget(runtime, environment, selector)
    }
    default:
      return localTarget(await resolveTargetWorktreeId(runtime, params))
  }
}

/** Whether the target is neither a member nor the home folder of the boundary's workstream. */
export function isOutsideWorkstream(boundary: WorkstreamBoundary, target: BoundaryTarget): boolean {
  return !getWorkstreamWorkerHooks().isMemberOrHome(boundary.workstreamId, target)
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
