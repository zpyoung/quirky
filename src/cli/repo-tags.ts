import type { RuntimeStatus } from '../shared/runtime-session-contracts'
import { PROJECT_TAGS_RUNTIME_CAPABILITY } from '../shared/worktree-runtime-capabilities'
import type { WorktreeTagMutation } from '../shared/worktree-tags/worktree-tag-types'
import { RuntimeClientError, type RuntimeClient } from './runtime-client'
import { getTagNames } from './worktree-create-tags'

/** The tag edits `repo set` asks for; undefined when it names no tag. */
export function getRepoTagChange(
  flags: Map<string, string | boolean>
): WorktreeTagMutation | undefined {
  const addTags = getTagNames(flags, 'tag')
  const removeTags = getTagNames(flags, 'untag')
  if (addTags.length === 0 && removeTags.length === 0) {
    return undefined
  }
  return {
    ...(addTags.length > 0 ? { addTags } : {}),
    ...(removeTags.length > 0 ? { removeTags } : {})
  }
}

/** Runs before the write: an older host strips the tags and still reports success. */
export async function requireProjectTagSupport(client: RuntimeClient): Promise<void> {
  const { result } = await client.call<RuntimeStatus>('status.get')
  if (!result.capabilities?.includes(PROJECT_TAGS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky host does not support project tags yet. Update Quirky on the execution host, or omit --tag and --untag. Nothing was changed.'
    )
  }
}
