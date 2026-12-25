import { z } from 'zod'
import { WORKTREE_TAG_COLORS } from '../../../src/shared/worktree-tags/worktree-tag-types'
import { rpcResultOrSkip, rpcResultOrThrowMessage } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import { salvagedTextList } from '../transport/salvaged-reply-fields'

// `tags` is optional: a host that predates them answers the same calls without the field.
const taggedRow = z.looseObject({ tags: salvagedTextList('tags') })

// A color a newer host adds reads as grey.
const catalogTag = z.looseObject({
  name: z.string(),
  color: z.enum(WORKTREE_TAG_COLORS).nullable().catch(null)
})

/** A host's tags. An older host refuses the method, which reads as having none to offer. */
export const hostTagsRead = rpcResultOrSkip({
  name: 'worktreeTag.list-or-skip',
  method: 'worktreeTag.list',
  read: rpcResultVariant('host-tags', z.object({ tags: z.array(catalogTag) }))
})

export const hostTagCreate = rpcResultOrThrowMessage({
  name: 'worktreeTag.mobile-create',
  method: 'worktreeTag.create',
  read: rpcResultVariant('host-tag-created', z.object({ tag: catalogTag }))
})

export const hostTagRecolor = rpcResultOrThrowMessage({
  name: 'worktreeTag.mobile-recolor',
  method: 'worktreeTag.update',
  read: rpcResultVariant('host-tag-recolored', z.object({ tag: catalogTag }))
})

export const worktreeTagsWrite = rpcResultOrThrowMessage({
  name: 'worktree.mobile-set-tags',
  method: 'worktree.set',
  read: rpcResultVariant('worktree-tagged', z.object({ worktree: taggedRow }))
})

export const folderWorkspaceTagsWrite = rpcResultOrThrowMessage({
  name: 'folderWorkspace.mobile-set-tags',
  method: 'folderWorkspace.update',
  // Null when the folder workspace is gone.
  read: rpcResultVariant(
    'folder-workspace-tagged',
    z.object({ folderWorkspace: taggedRow.nullable() })
  )
})
