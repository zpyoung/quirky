import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../shared/constants'
import { TAG_NAME_MAX } from '../shared/worktree-tags/worktree-tag-types'
import { WorktreeTagPersistence } from './persistence/loading-store/worktree-tag-persistence'
import type { WriteSchedulingOperations } from './persistence/loading-store/write-scheduling'
import {
  assertWorkspaceCreateTags,
  workspaceCreateTagFields,
  WorkspaceCreateTagsRefusedError
} from './workspace-create-tags'

vi.mock('./persistence/loading-store/write-scheduling', () => ({ scheduleSave: vi.fn() }))

function hostCatalog() {
  const state = getDefaultPersistedState('/tmp/home')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scheduleSave is mocked above, so the scheduler is never read.
  const scheduling = {} as WriteSchedulingOperations
  return new WorktreeTagPersistence({ state }, scheduling)
}

describe('tags on a workspace create', () => {
  it('assigns the catalog spelling once and adds an unknown name in grey', () => {
    const store = hostCatalog()
    store.createWorktreeTag('Urgent', 'red')

    expect(workspaceCreateTagFields(store, ['urgent', ' URGENT ', 'new one'])).toEqual({
      tags: ['new one', 'Urgent']
    })
    expect(store.listWorktreeTags()).toMatchObject([
      { name: 'new one', color: null },
      { name: 'Urgent', color: 'red' }
    ])
  })

  it.each([undefined, []])('writes no tags field for an untagged create (%s)', (tags) => {
    const store = hostCatalog()
    expect(() => assertWorkspaceCreateTags(store, tags)).not.toThrow()
    expect(workspaceCreateTagFields(store, tags)).toEqual({})
  })

  it.each([
    ['a blank name', '  '],
    ['a name over the limit', 'x'.repeat(TAG_NAME_MAX + 1)]
  ])('refuses %s without adding its valid neighbour to the catalog', (_case, name) => {
    const store = hostCatalog()
    expect(() => assertWorkspaceCreateTags(store, ['fine', name])).toThrow(
      new WorkspaceCreateTagsRefusedError('invalid_tag_name')
    )
    expect(store.listWorktreeTags()).toEqual([])
  })
})
