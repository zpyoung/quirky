import type { ScopeLease, ScopeSnapshot } from '../contracts/workstreams-scope-v1'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { sha256Hex } from '../store/pipelines-db'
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

/** Says which workspace Quirky refused at startup, worded so the Pipelines form shows it as written. */
export function refusedStartupReadMessage(label: string): string {
  return `This workstream has a workspace Quirky wouldn't let Pipelines read for this run: "${label}", so nothing was started. If it is in another project, start one run per project with "Run pipeline…" on a new workspace in each project.`
}

/** Reads every Git member's starting commit; the caller rolls back the lease on failure. */
export async function readPipelineStartingCommits(
  deps: {
    gates: GateExecutionPorts
    checkScopeProject?: (projectKey: string, snapshot: ScopeSnapshot) => Promise<void>
  },
  projectKey: string,
  input: {
    runId: string
    snapshot: ScopeSnapshot
    lease: ScopeLease
  }
): Promise<Record<string, string>> {
  const startingCommitByMember: Record<string, string> = {}
  await deps.checkScopeProject?.(projectKey, input.snapshot)
  for (const member of input.snapshot.members) {
    if (member.kind === 'git') {
      const st = await deps.gates
        .readWorkspaceState({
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
        .catch((error: unknown) => {
          if (error instanceof Error && error.message === 'scope_denied') {
            throw new Error(refusedStartupReadMessage(member.label))
          }
          throw error
        })
      if (st.state === 'git' && st.headOid) {
        startingCommitByMember[member.memberKey] = st.headOid
      }
    }
  }
  return startingCommitByMember
}
