import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import { parseExecutionHostId, type ExecutionHostId } from '../../../../../shared/execution-host'
import { WORKTREE_TAGS_RUNTIME_CAPABILITY } from '../../../../../shared/worktree-runtime-capabilities'
import { missingCreateTags } from '../../../../../shared/worktree-tags/worktree-create-tags'
import type { Worktree } from '../../../../../shared/worktree/types'
import { assignWorktreeTags, publishAssignedTags, type TagWriteResult } from './tag-catalog-store'
import { describeTagWriteFailure } from './tag-write-failure-message'

/** True only when a paired server has said it can't tag; an unreachable one is asked at create. */
export function hostLacksTagSupport(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  executionHostId: ExecutionHostId | null | undefined
): boolean {
  const host = parseExecutionHostId(executionHostId)
  if (host?.kind !== 'runtime') {
    return false
  }
  const status = state.runtimeStatusByEnvironmentId.get(host.environmentId)?.status
  return status ? status.capabilities?.includes(WORKTREE_TAGS_RUNTIME_CAPABILITY) !== true : false
}

type CreatedWorkspace = Pick<Worktree, 'id' | 'hostId' | 'tags' | 'displayName'>

async function assignMissingTags(
  created: CreatedWorkspace,
  requested: readonly string[]
): Promise<TagWriteResult> {
  const missing = missingCreateTags(created.tags, requested)
  if (missing.length === 0) {
    await publishAssignedTags(created.hostId, requested)
    return { ok: true }
  }
  return assignWorktreeTags({ ...created, tags: created.tags ?? [] }, { addTags: missing })
}

/**
 * Finishes the tags of a workspace that now exists. A host that predates tags on create returns it
 * untagged, so they are written to that same workspace; a failure offers only that write again.
 */
export async function settleCreatedWorkspaceTags(
  created: CreatedWorkspace,
  requested: readonly string[]
): Promise<void> {
  const result = await assignMissingTags(created, requested).catch(
    (error: unknown): TagWriteResult => ({
      ok: false,
      code: 'write_failed',
      message: error instanceof Error ? error.message : String(error)
    })
  )
  if (result.ok) {
    return
  }
  toast.error(
    translate(
      'auto.components.sidebar.createdWorkspaceTags.notAssigned',
      '“{{name}}” was created without its tags',
      { name: created.displayName }
    ),
    {
      description: describeTagWriteFailure(result),
      action: {
        label: translate('auto.components.sidebar.createdWorkspaceTags.tagAgain', 'Tag again'),
        onClick: () => void settleCreatedWorkspaceTags(created, requested)
      }
    }
  )
}
