import type { WorkspaceKey } from '../folder-workspace-types'
import { isOneOffWorkstream } from './one-off-run'
import type { Workstream } from './workstream-types'

/**
 * Workspace keys on `hostId` that belong to an active workstream (members and the home folder),
 * mapped to that workstream's id. The sidebar hides them from the project list. Archived
 * workstreams and one-off runs claim nothing; on a duplicate claim the first workstream wins.
 */
export function buildWorkstreamDiversion(
  workstreams: readonly Pick<Workstream, 'id' | 'archivedAt' | 'members' | 'home' | 'oneOff'>[],
  hostId: string
): ReadonlyMap<WorkspaceKey, string> {
  const diverted = new Map<WorkspaceKey, string>()
  for (const workstream of workstreams) {
    if (workstream.archivedAt !== null || isOneOffWorkstream(workstream)) {
      continue
    }
    const claims = [workstream.home, ...workstream.members]
    for (const claim of claims) {
      if (claim.hostId === hostId && !diverted.has(claim.workspaceKey)) {
        diverted.set(claim.workspaceKey, workstream.id)
      }
    }
  }
  return diverted
}
