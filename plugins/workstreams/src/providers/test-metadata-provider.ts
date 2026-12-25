import type { Context } from '@quirky/plugin-sdk'
import {
  scopeTestMetadataParams,
  scopeTestMetadataResult,
  type ScopeTestMetadataResult
} from '../contracts/test-metadata-v1'
import { memberProjectKey, workspaceIdentity } from '../domain/member-project'
import { readWorkspaceTestMetadata } from '../domain/workspace-test-metadata'
import type { WorkstreamsDb } from '../store/workstreams-db'

/** Answers `scope.testMetadata` for a scope member, or for a workspace of the calling project. */
export async function readScopeTestMetadata(
  context: Pick<Context, 'projects' | 'workspaces' | 'invocation'>,
  db: WorkstreamsDb,
  projectKey: string,
  rawInput: unknown
): Promise<ScopeTestMetadataResult> {
  const { target } = scopeTestMetadataParams.parse(rawInput)
  const catalog = await context.projects.catalog()
  const member =
    target.kind === 'member'
      ? db
          .getWorkstream(projectKey, target.scopeId)
          ?.members.find((candidate) => candidate.memberKey === target.memberKey)
      : {
          workspaceId: target.workspaceId,
          hostId: 'local',
          isFolder: target.workspaceId.startsWith('folder:')
        }
  if (!member) {
    return { status: 'unavailable', reason: 'not_found' }
  }
  // workspaces@1 reads local paths even when a member names another host.
  if (member.hostId !== 'local') {
    return { status: 'unavailable', reason: 'peer_unsupported' }
  }
  const owner = memberProjectKey(catalog, projectKey, member)
  const readable = context.invocation?.readProjectKeys
  const permitted =
    owner === projectKey ||
    (target.kind === 'member' && owner !== null && (!readable || readable.includes(owner)))
  if (!permitted) {
    return { status: 'unavailable', reason: 'scope_denied' }
  }
  return scopeTestMetadataResult.parse(
    await readWorkspaceTestMetadata(
      context.workspaces,
      projectKey,
      workspaceIdentity(member.workspaceId)
    )
  )
}
