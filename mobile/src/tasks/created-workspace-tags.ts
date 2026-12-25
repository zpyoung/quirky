import { missingCreateTags } from '../../../src/shared/worktree-tags/worktree-create-tags'
import type { RpcClient } from '../transport/rpc-client'
import { folderWorkspaceTagsWrite, worktreeTagsWrite } from '../worktree/workspace-tag-operations'

export type CreatedWorkspaceTags = {
  client: RpcClient
  target: { worktreeId: string } | { folderWorkspaceId: string }
  /** What the create reply said the workspace holds; absent when the reply doesn't carry tags. */
  assigned: readonly string[] | undefined
  requested: readonly string[]
}

/**
 * Finishes the tags of a workspace that now exists, answering a warning when it can't. A host that
 * predates tags on create drops them, and adding a tag twice is harmless, so any the reply doesn't
 * confirm are added to that same workspace.
 */
export async function settleCreatedWorkspaceTags(
  args: CreatedWorkspaceTags
): Promise<string | undefined> {
  const addTags = missingCreateTags(args.assigned, args.requested)
  if (addTags.length === 0) {
    return undefined
  }
  const stored = await addWorkspaceTags(args.client, args.target, addTags).catch(() => undefined)
  const refused = missingCreateTags(stored, addTags)
  return refused.length === 0
    ? undefined
    : `The workspace was created, but its tags were not assigned: ${refused.join(', ')}. Touch and hold the workspace in the list to add them.`
}

async function addWorkspaceTags(
  client: RpcClient,
  target: CreatedWorkspaceTags['target'],
  addTags: string[]
): Promise<readonly string[] | undefined> {
  if ('worktreeId' in target) {
    const reply = await worktreeTagsWrite.request(client, {
      worktree: `id:${target.worktreeId}`,
      addTags
    })
    return worktreeTagsWrite.interpret(reply).worktree.tags
  }
  const reply = await folderWorkspaceTagsWrite.request(client, {
    folderWorkspaceId: target.folderWorkspaceId,
    updates: { addTags }
  })
  return folderWorkspaceTagsWrite.interpret(reply).folderWorkspace?.tags
}
