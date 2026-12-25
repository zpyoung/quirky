import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import type { RuntimeStatus } from '../../../shared/runtime-types'
import { WORKTREE_TAGS_RUNTIME_CAPABILITY } from '../../../shared/worktree-runtime-capabilities'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'

/** Refuses a tagged create before anything exists: an older host drops the names and succeeds. */
export async function assertTargetAssignsCreateTags(target: RuntimeClientTarget): Promise<void> {
  // Why local is asked too: a paired web client's local target is its server, which may be older.
  const supported =
    target.kind === 'environment'
      ? await runtimeEnvironmentSupportsCapability(
          target.environmentId,
          WORKTREE_TAGS_RUNTIME_CAPABILITY
        )
      : (await callRuntimeRpc<RuntimeStatus>(target, 'status.get', {})).capabilities?.includes(
          WORKTREE_TAGS_RUNTIME_CAPABILITY
        )
  if (!supported) {
    throw new Error(
      translate(
        'auto.store.slices.worktrees.metadata.worktree.meta.persist.worktreeTags',
        'Update the remote runtime to tag this workspace'
      )
    )
  }
}
