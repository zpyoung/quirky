import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/constants'
import type { FolderWorkspace } from '../../../shared/folder-workspace-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { TAG_NAME_MAX } from '../../../shared/worktree-tags/worktree-tag-types'
import { WorktreeTagPersistence } from './worktree-tag-persistence'
import { scheduleSave, type WriteSchedulingOperations } from './write-scheduling'

vi.mock('./write-scheduling', () => ({ scheduleSave: vi.fn() }))

function meta(tags?: string[]): WorktreeMeta {
  return {
    displayName: '',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...(tags ? { tags } : {})
  }
}

function folder(id: string, tags?: string[]): FolderWorkspace {
  return {
    id,
    projectGroupId: 'group-1',
    name: id,
    folderPath: `/work/${id}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...(tags ? { tags } : {})
  }
}

function createTags() {
  const state = getDefaultPersistedState('/tmp/home')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scheduleSave is mocked above, so the scheduler is never read.
  const scheduling = {} as WriteSchedulingOperations
  return { state, tags: new WorktreeTagPersistence({ state }, scheduling) }
}

function errorOf(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return 'did not throw'
}

describe('WorktreeTagPersistence catalog', () => {
  it('keys tags by normalized name and keeps the original casing for display', () => {
    const { state, tags } = createTags()
    expect(tags.createWorktreeTag('  Urgent ', 'red')).toMatchObject({
      name: 'Urgent',
      color: 'red'
    })
    expect(Object.keys(state.worktreeTags ?? {})).toEqual(['urgent'])
    expect(errorOf(() => tags.createWorktreeTag('URGENT'))).toBe('tag_exists')
  })

  it('rejects empty and over-long names', () => {
    const { tags } = createTags()
    expect(errorOf(() => tags.createWorktreeTag('   '))).toBe('invalid_tag_name')
    expect(errorOf(() => tags.createWorktreeTag('x'.repeat(TAG_NAME_MAX + 1)))).toBe(
      'invalid_tag_name'
    )
    expect(tags.createWorktreeTag('x'.repeat(TAG_NAME_MAX)).name).toHaveLength(TAG_NAME_MAX)
  })

  it('lists tags sorted by display name', () => {
    const { tags } = createTags()
    tags.createWorktreeTag('beta')
    tags.createWorktreeTag('Alpha')
    expect(tags.listWorktreeTags().map((tag) => tag.name)).toEqual(['Alpha', 'beta'])
  })

  it('renames and recolors in place, rewriting assignments in the same save', () => {
    const { state, tags } = createTags()
    tags.createWorktreeTag('wip', 'red')
    const row = meta(['wip'])
    state.worktreeMeta = { 'repo::/a': row }
    state.worktreeMetaByIdentity = { 'wt2:local:1': row }
    state.folderWorkspaces = [folder('f1', ['wip'])]
    vi.mocked(scheduleSave).mockClear()

    expect(tags.updateWorktreeTag('WIP', { newName: 'Doing', color: 'blue' })).toMatchObject({
      name: 'Doing',
      color: 'blue'
    })

    expect(row.tags).toEqual(['Doing'])
    expect(state.folderWorkspaces[0].tags).toEqual(['Doing'])
    expect(Object.keys(state.worktreeTags ?? {})).toEqual(['doing'])
    expect(scheduleSave).toHaveBeenCalledTimes(1)
  })

  it('merges a rename onto an existing name, keeping the target color and not duplicating', () => {
    const { state, tags } = createTags()
    tags.createWorktreeTag('a', 'red')
    tags.createWorktreeTag('B', 'blue')
    const both = meta(['a', 'B'])
    const onlyA = meta(['a'])
    state.worktreeMeta = { 'repo::/both': both, 'repo::/only-a': onlyA }

    const merged = tags.updateWorktreeTag('a', { newName: 'b', color: 'green' })

    expect(merged).toMatchObject({ name: 'B', color: 'blue' })
    expect(both.tags).toEqual(['B'])
    expect(onlyA.tags).toEqual(['B'])
    expect(Object.keys(state.worktreeTags ?? {})).toEqual(['b'])
  })

  it('fails to update a tag the catalog does not have', () => {
    const { tags } = createTags()
    expect(errorOf(() => tags.updateWorktreeTag('ghost', { color: 'red' }))).toBe('tag_not_found')
  })

  it('deletes a tag from every assignment and counts each record once', () => {
    const { state, tags } = createTags()
    tags.createWorktreeTag('old')
    const shared = meta(['old', 'keep'])
    state.worktreeMeta = { 'repo::/a': shared }
    state.worktreeMetaByIdentity = { 'wt2:local:1': shared }
    state.folderWorkspaces = [folder('f1', ['old']), folder('f2', ['keep'])]

    expect(tags.deleteWorktreeTag('OLD')).toEqual({ removedFrom: 2 })

    expect(shared.tags).toEqual(['keep'])
    expect(state.folderWorkspaces[0].tags).toBeUndefined()
    expect(state.worktreeTags).toEqual({})
  })

  it('treats deleting an unknown tag as a no-op success', () => {
    const { tags } = createTags()
    vi.mocked(scheduleSave).mockClear()
    expect(tags.deleteWorktreeTag('ghost')).toEqual({ removedFrom: 0 })
    expect(scheduleSave).not.toHaveBeenCalled()
  })
})

describe('WorktreeTagPersistence assignment', () => {
  it('creates unknown tags grey and returns the catalog casing, sorted', () => {
    const { state, tags } = createTags()
    tags.createWorktreeTag('Urgent', 'red')

    expect(tags.assignWorktreeTags(undefined, { add: ['urgent', 'Zeta', 'alpha'] })).toEqual([
      'alpha',
      'Urgent',
      'Zeta'
    ])
    expect(state.worktreeTags?.zeta).toMatchObject({ name: 'Zeta', color: null })
  })

  it('is idempotent', () => {
    const { tags } = createTags()
    const first = tags.assignWorktreeTags(undefined, { add: ['a', 'b'] })
    expect(tags.assignWorktreeTags(first, { add: ['a', 'b'] })).toEqual(first)
    expect(tags.assignWorktreeTags(first, { remove: ['c'] })).toEqual(first)
  })

  it('lets remove win when a name is in both lists, without creating it', () => {
    const { state, tags } = createTags()
    expect(
      tags.assignWorktreeTags(['keep', 'drop'], { add: ['drop', 'new'], remove: ['DROP'] })
    ).toEqual(['keep', 'new'])
    expect(state.worktreeTags?.drop).toBeUndefined()
  })

  it('refuses an invalid name before changing anything', () => {
    const { state, tags } = createTags()
    expect(errorOf(() => tags.assignWorktreeTags([], { add: ['ok', ' '] }))).toBe(
      'invalid_tag_name'
    )
    expect(state.worktreeTags?.ok).toBeUndefined()
  })
  it('treats names that collide with Object.prototype members like any other tag', () => {
    const { tags } = createTags()
    for (const name of ['__proto__', 'constructor', 'toString']) {
      expect(tags.createWorktreeTag(name).name).toBe(name)
      expect(tags.assignWorktreeTags([], { add: [name] })).toEqual([name])
    }
    expect(tags.listWorktreeTags().map((tag) => tag.name)).toEqual([
      '__proto__',
      'constructor',
      'toString'
    ])
    expect(Object.getPrototypeOf({})).toBe(Object.prototype)
    expect(Object.prototype).not.toHaveProperty('name')
    expect(tags.deleteWorktreeTag('__proto__')).toEqual({ removedFrom: 0 })
    expect(tags.listWorktreeTags()).toHaveLength(2)
  })
})
