import { z } from 'zod'
import { rpcResultOrSkip, rpcResultOrThrowMessage } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { salvagedTextList } from '../transport/salvaged-reply-fields'

// `tags` is optional: a host that predates them answers the same calls without the field.
const taggedRow = z.looseObject({ tags: salvagedTextList('tags') })

/** A host's tag names. An older host refuses the method, which reads as having no tags to offer. */
export const hostTagsRead = rpcResultOrSkip({
  name: 'worktreeTag.list-or-skip',
  method: 'worktreeTag.list',
  read: rpcResultVariant(
    'host-tags',
    z.object({ tags: z.array(z.looseObject({ name: z.string() })) })
  )
})

export const worktreeTagsAdd = rpcResultOrThrowMessage({
  name: 'worktree.mobile-add-tags',
  method: 'worktree.set',
  read: rpcResultVariant('worktree-tagged', z.object({ worktree: taggedRow }))
})

export const folderWorkspaceTagsAdd = rpcResultOrThrowMessage({
  name: 'folderWorkspace.mobile-add-tags',
  method: 'folderWorkspace.update',
  read: rpcResultVariant('folder-workspace-tagged', z.object({ folderWorkspace: taggedRow }))
})
