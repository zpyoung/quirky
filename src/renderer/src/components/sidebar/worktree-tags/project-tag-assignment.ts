import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getProjectGroupHostId } from '@/store/slices/project-group-owner-routing'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host'
import type { ProjectGroup } from '../../../../../shared/project-group-types'
import type { Repo } from '../../../../../shared/repo-types'
import { PROJECT_TAGS_RUNTIME_CAPABILITY } from '../../../../../shared/worktree-runtime-capabilities'
import type { WorktreeTagMutation } from '../../../../../shared/worktree-tags/worktree-tag-types'
import { publishAssignedTags, type TagWriteResult } from './tag-catalog-store'

/** An older or unreachable host cannot take project tags; it would strip them and report success. */
export function hostSupportsProjectTags(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  hostId: ExecutionHostId
): boolean {
  const host = parseExecutionHostId(hostId)
  return (
    host?.kind !== 'runtime' ||
    state.runtimeStatusByEnvironmentId
      .get(host.environmentId)
      ?.status?.capabilities?.includes(PROJECT_TAGS_RUNTIME_CAPABILITY) === true
  )
}

async function assignOnHost(
  hostId: ExecutionHostId,
  change: WorktreeTagMutation,
  write: () => Promise<boolean>
): Promise<TagWriteResult> {
  if (!hostSupportsProjectTags(useAppStore.getState(), hostId)) {
    return { ok: false, code: 'unsupported_host' }
  }
  if (!(await write())) {
    return { ok: false, code: 'write_failed' }
  }
  await publishAssignedTags(hostId, change.addTags ?? [])
  return { ok: true }
}

/** Tags one checkout of a project on the host that owns it; its worktrees inherit the change. */
export function assignRepoTags(repo: Repo, change: WorktreeTagMutation): Promise<TagWriteResult> {
  const hostId = getRepoExecutionHostId(repo)
  return assignOnHost(hostId, change, () =>
    useAppStore.getState().updateRepo(repo.id, change, { hostId })
  )
}

export function assignProjectGroupTags(
  group: ProjectGroup,
  change: WorktreeTagMutation
): Promise<TagWriteResult> {
  const hostId = getProjectGroupHostId(group)
  return assignOnHost(hostId, change, () =>
    useAppStore.getState().updateProjectGroup(group.id, change, { hostId })
  )
}
