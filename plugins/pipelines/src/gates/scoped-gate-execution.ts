import type { PipelineRunRecord } from '../engine/run-state'
import type { GateExecutionPorts } from './gate-evaluator'

/** Binds gate operations to their run and records host failures as unavailable member evidence. */
export function scopeGateExecution(
  run: PipelineRunRecord,
  ports: GateExecutionPorts
): GateExecutionPorts {
  const lease = run.lease
  const scope = lease
    ? { scopeId: run.scopeId, runId: run.runId, leaseId: lease.leaseId, token: lease.token }
    : undefined
  return {
    ...ports,
    async readWorkspaceState(query) {
      try {
        return await ports.readWorkspaceState({
          ...query,
          ...(ports.supportsScopeReads && scope ? { scope } : {})
        })
      } catch (error) {
        return {
          state: 'unavailable',
          reason:
            error instanceof Error && error.message.includes('scope_denied')
              ? 'scope_denied'
              : 'git_unreadable'
        }
      }
    },
    async runSnapshot(request) {
      try {
        return await ports.runSnapshot({
          ...request,
          ...(ports.supportsScopeExecution && scope ? { scope } : {})
        })
      } catch (error) {
        return {
          status: 'unavailable',
          reason:
            error instanceof Error && error.message.includes('scope_denied')
              ? 'scope_denied'
              : 'snapshot_failed'
        }
      }
    }
  }
}
