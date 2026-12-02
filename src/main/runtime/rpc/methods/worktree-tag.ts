import { defineMethod } from '../core'
import {
  WorktreeTagCreate,
  WorktreeTagDelete,
  WorktreeTagUpdate
} from '../../../../shared/rpc-contract/worktree-tag-params'

export const WORKTREE_TAG_METHODS = [
  defineMethod({
    name: 'worktreeTag.list',
    permission: 'workspace',
    params: null,
    handler: (_params, { runtime }) => ({ tags: runtime.listWorktreeTags() })
  }),
  defineMethod({
    name: 'worktreeTag.create',
    permission: 'workspace',
    params: WorktreeTagCreate,
    handler: (params, { runtime }) => ({
      tag: runtime.createWorktreeTag(params.name, params.color)
    })
  }),
  defineMethod({
    name: 'worktreeTag.update',
    permission: 'workspace',
    params: WorktreeTagUpdate,
    handler: (params, { runtime }) => ({
      tag: runtime.updateWorktreeTag(params.name, {
        newName: params.newName,
        color: params.color
      })
    })
  }),
  defineMethod({
    name: 'worktreeTag.delete',
    permission: 'workspace',
    params: WorktreeTagDelete,
    handler: (params, { runtime }) => runtime.deleteWorktreeTag(params.name)
  })
]
