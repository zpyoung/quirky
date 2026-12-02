import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { classifyMethod } from '../../../shared/public-rpc/method-classification'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/structured-agent-session-projection'
import type { OrchestrationSessionCaller } from '../orchestration/orchestration-caller-identity'
import { getWorkstreamWorkerHooks } from '../orchestration/workstream-worker-hooks'
import { resolveDestructiveForCall } from './destructive-previewers'

/** A verified workstream orchestrator, whose writes outside its workstream must ask the user. */
export type WorkstreamBoundary = { workstreamId: string }

/**
 * Whether a method changes state, which is what the boundary guards: a public `mutate` spec or
 * any method carrying a destructive category. Reads are never gated.
 */
function isMutation(method: string, params: unknown): boolean {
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
    default:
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
  if (!caller || !isMutation(method, params)) {
    return null
  }
  return getWorkstreamWorkerHooks().workstreamForOrchestratorSession(caller.sessionId)
}

/** Whether the target is neither a member nor the home folder of the boundary's workstream. */
export function isOutsideWorkstream(boundary: WorkstreamBoundary, worktreeId: string): boolean {
  return !getWorkstreamWorkerHooks().isMemberOrHome(boundary.workstreamId, {
    hostId: LOCAL_EXECUTION_HOST_ID,
    worktreeId
  })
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
