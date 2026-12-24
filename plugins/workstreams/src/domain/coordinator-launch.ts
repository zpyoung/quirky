import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import type { WorkstreamRecord } from './workstream-types'

const startingCoordinators = new Set<string>()

/** Records that this workstream's coordinator launch was sent and its outcome isn't saved yet. */
export function markCoordinatorStarting(workstreamId: string): void {
  startingCoordinators.add(workstreamId)
}

/** Whether this worker is still waiting on the host to start this workstream's coordinator. */
export function isCoordinatorStarting(workstreamId: string): boolean {
  return startingCoordinators.has(workstreamId)
}

/**
 * Saves a first coordinator launch onto the workstream it was started for, stopping the workstream
 * with the reason when it failed. Leaves a workstream that was closed, reopened or rehomed meanwhile.
 */
export function saveCoordinatorLaunch(
  db: WorkstreamsDb,
  nowMs: () => number,
  initial: WorkstreamRecord,
  launched: Awaited<ReturnType<Context['sessions']['launch']>> | null,
  reason: string | null
): void {
  startingCoordinators.delete(initial.id)
  db.transaction(() => {
    const record = db.getWorkstream(initial.projectKey, initial.id)
    if (
      !record ||
      record.status !== 'active' ||
      record.lifecycleEpoch !== initial.lifecycleEpoch ||
      record.homeWorkspaceId !== initial.homeWorkspaceId ||
      record.orchestratorSessionId
    ) {
      return
    }
    const revision = record.revision
    if (launched?.status === 'started') {
      record.orchestratorSessionId = launched.sessionId
      record.sessions.push({
        sessionId: launched.sessionId,
        role: 'orchestrator',
        memberKey: initial.members[0]?.memberKey ?? null,
        hostId: initial.ownerHostId,
        agent: launched.agent,
        model: launched.model,
        startedAt: launched.startedAt,
        stoppedAt: null
      })
    }
    if (reason) {
      record.status = 'stopped'
      record.stopReason = reason
    }
    record.revision += 1
    record.updatedAt = nowMs()
    if (!db.updateWorkstreamCas(record, revision)) {
      throw new Error('Workstream changed while saving orchestrator startup.')
    }
  })
}
