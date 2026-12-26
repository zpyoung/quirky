import { isLimitedAgentSession } from '../../../shared/agent-session-launch-bounds'
import type { ConsultRecord } from '../consult/peer-session-registry'
import { workspaceTree } from './delegated-copies'
import type { DelegationHostPorts } from './delegated-task-run'

type Refused = { refusal: string }

/** Where a lead's specialists work, or why it may have none. */
export async function leadWorkspace(
  { engine, workspaceFolder }: Pick<DelegationHostPorts, 'engine' | 'workspaceFolder'>,
  leadSessionId: string
): Promise<{ lead: ConsultRecord; folder: string } | Refused> {
  const lead = engine.ports.store.getRecord(leadSessionId)
  const folder = await workspaceFolder(leadSessionId)
  if (!lead || folder === null) {
    return { refusal: 'This chat has no workspace here to delegate in.' }
  }
  // Its bounds hold its own program only, so a specialist would work outside them.
  return isLimitedAgentSession(lead)
    ? {
        refusal:
          'This chat was started with limits or without the person’s own settings, and they would not hold a specialist.'
      }
    : { lead, folder }
}

/** The files that specialists' copies start from now. */
export async function isolatedStart(
  ports: Pick<DelegationHostPorts, 'engine' | 'workspaceFolder'>,
  leadSessionId: string
): Promise<{ tree: string } | Refused> {
  const workspace = await leadWorkspace(ports, leadSessionId)
  return 'refusal' in workspace
    ? workspace
    : workspaceTree(workspace.folder).catch((error: unknown) => ({
        refusal: error instanceof Error ? error.message : String(error)
      }))
}
