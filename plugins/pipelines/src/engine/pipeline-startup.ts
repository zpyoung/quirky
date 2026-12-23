import type { ScopeLease, ScopeSnapshot } from '../contracts/workstreams-scope-v1'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { sha256Hex } from '../store/pipelines-db'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'

/** Releases a failed startup lease, refusing to proceed until cleanup is confirmed. */
export async function releaseFailedPipelineStart(
  scope: WorkstreamsScopePort,
  projectKey: string,
  operationId: string,
  lease: ScopeLease
): Promise<void> {
  const released = await scope.release(projectKey, {
    operationId: `rel_failed_${sha256Hex(`${operationId}:${lease.leaseId}`).slice(0, 24)}`,
    leaseId: lease.leaseId,
    token: lease.token,
    scopeId: lease.scopeId,
    outcome: 'failed',
    prUrl: null
  })
  if (released.status === 'refused') {
    throw new Error(`scope_release_refused:${released.code}`)
  }
}

/** Reads every Git member's starting commit or rolls back the attached lease on failure. */
export async function readPipelineStartingCommits(
  deps: {
    runs: PipelineRunStore
    scope: WorkstreamsScopePort
    gates: GateExecutionPorts
    checkScopeProject?: (projectKey: string, snapshot: ScopeSnapshot) => Promise<void>
    nowMs: () => number
  },
  projectKey: string,
  input: {
    operationId: string
    runId: string
    snapshot: ScopeSnapshot
    lease: ScopeLease
    ownsLease: boolean
  }
): Promise<Record<string, string>> {
  const startingCommitByMember: Record<string, string> = {}
  try {
    await deps.checkScopeProject?.(projectKey, input.snapshot)
    for (const member of input.snapshot.members) {
      if (member.kind === 'git') {
        const st = await deps.gates.readWorkspaceState({
          projectKey,
          workspaceId: member.workspaceId,
          hostId: member.hostId,
          ...(deps.gates.supportsScopeReads
            ? {
                scope: {
                  runId: input.runId,
                  scopeId: input.snapshot.scopeId,
                  leaseId: input.lease.leaseId,
                  token: input.lease.token
                }
              }
            : {})
        })
        if (st.state === 'git' && st.headOid) {
          startingCommitByMember[member.memberKey] = st.headOid
        }
      }
    }
  } catch (error) {
    // one-off startup owns rollback of its pre-acquired scope.
    if (input.ownsLease) {
      deps.runs.saveReceipt(
        projectKey,
        input.operationId,
        'engine.apply.rollback',
        'pending',
        { scopeId: input.snapshot.scopeId },
        input.lease,
        deps.nowMs()
      )
      await releaseFailedPipelineStart(deps.scope, projectKey, input.operationId, input.lease)
    }
    throw error
  }
  return startingCommitByMember
}
