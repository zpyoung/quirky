import type { Context, ProjectCatalog } from '@quirky/plugin-sdk'
import type { ConsultationPorts } from '../consultation/consultation-flow'
import { resolveWorkspace, type WorkspaceMember } from '../repository/workspace-members'
import type { AdoptedMap, Domain } from '../store/ownership-records'
import type { ProjectLedger } from '../store/project-ledger'

export type Caller = { subject: string; session: string | null; workspaceId: string | null }
export type ReviewScope = {
  ledger: ProjectLedger
  context: Pick<Context, 'executionSnapshots' | 'workspaces' | 'requests'>
  catalog: ProjectCatalog
  caller: Caller
  ports: ConsultationPorts
}
export class OwnershipRefusal extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'OwnershipRefusal'
  }
}

export type MappedWorkspace = { member: WorkspaceMember; adopted: AdoptedMap; domains: Domain[] }

export function mappedMember(scope: ReviewScope, workspaceId: string): MappedWorkspace {
  const { ledger, catalog } = scope
  const member = resolveWorkspace(catalog, ledger.projectKey, workspaceId)
  if (!member) {
    throw new OwnershipRefusal('scope_denied', 'That workspace is not in this project.')
  }
  const adopted = ledger.adoptedMap(member.memberKey)
  if (!adopted) {
    throw new OwnershipRefusal(
      'no_map',
      'Nobody has accepted an ownership map for this repository or folder yet.'
    )
  }
  const domains = ledger.settings().domains.filter((entry) => entry.memberKey === member.memberKey)
  return { member, adopted, domains }
}
