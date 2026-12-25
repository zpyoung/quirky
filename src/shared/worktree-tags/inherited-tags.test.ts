import { describe, expect, it } from 'vitest'
import type { ProjectGroup } from '../project-group-types'
import { createProjectGroup } from '../project-groups'
import type { Repo } from '../repo-types'
import { buildInheritedTagIndex, matchingTags } from './inherited-tags'

function repo(id: string, overrides: Partial<Repo> = {}): Repo {
  return { id, path: `/${id}`, displayName: id, badgeColor: '', addedAt: 0, ...overrides }
}

function group(id: string, overrides: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    ...createProjectGroup({ name: id, createdFrom: 'manual', tabOrder: 0 }),
    id,
    ...overrides
  }
}

const GROUPS = [
  group('org', { tags: ['company'] }),
  group('team', { parentGroupId: 'org', tags: ['Backend'] }),
  group('other', { tags: ['ops'] })
]

describe('buildInheritedTagIndex', () => {
  it('gives every worktree of a project its tags, then the tags of each group around it', () => {
    const index = buildInheritedTagIndex(
      [repo('api', { projectGroupId: 'team', tags: ['service'] })],
      GROUPS
    )
    expect(index.tagsOfWorktree({ repoId: 'api', tags: ['mine'] })).toEqual([
      'mine',
      'service',
      'Backend',
      'company'
    ])
    expect(index.inheritedByWorktree({ repoId: 'api', tags: [] })).toEqual([
      { name: 'service', source: { kind: 'project', name: 'api' } },
      { name: 'Backend', source: { kind: 'project-group', name: 'team' } },
      { name: 'company', source: { kind: 'project-group', name: 'org' } }
    ])
  })

  it('reads the group a worktree was placed in ahead of its project’s, and ignores a removed one', () => {
    const index = buildInheritedTagIndex([repo('api', { projectGroupId: 'team' })], GROUPS)
    expect(index.tagsOfWorktree({ repoId: 'api', projectGroupId: 'other', tags: [] })).toEqual([
      'ops'
    ])
    expect(index.tagsOfWorktree({ repoId: 'api', projectGroupId: 'gone', tags: [] })).toEqual([
      'Backend',
      'company'
    ])
  })

  it('gives a folder workspace its group’s tags', () => {
    const index = buildInheritedTagIndex([], GROUPS)
    expect(index.tagsOfFolderWorkspace({ projectGroupId: 'team', tags: ['notes'] })).toEqual([
      'notes',
      'Backend',
      'company'
    ])
    expect(index.tagsOfWorktree({ repoId: 'folder-workspace:team', tags: [] })).toEqual([
      'Backend',
      'company'
    ])
  })

  it('does not report a tag the workspace holds itself as inherited, whatever its casing', () => {
    const index = buildInheritedTagIndex([repo('api', { tags: ['Service'] })], [])
    expect(index.inheritedByWorktree({ repoId: 'api', tags: ['service'] })).toEqual([])
    expect(index.tagsOfWorktree({ repoId: 'api', tags: ['service'] })).toEqual(['service'])
  })

  it('reads the copy of a same-id project and group on the workspace’s own host', () => {
    const index = buildInheritedTagIndex(
      [
        repo('api', { projectGroupId: 'team', tags: ['here'] }),
        repo('api', { projectGroupId: 'team', executionHostId: 'runtime:box', tags: ['there'] })
      ],
      [
        group('team', { tags: ['local-team'] }),
        group('team', { executionHostId: 'runtime:box', tags: ['box-team'] })
      ]
    )
    expect(index.tagsOfWorktree({ repoId: 'api', hostId: 'local', tags: [] })).toEqual([
      'here',
      'local-team'
    ])
    expect(index.tagsOfWorktree({ repoId: 'api', hostId: 'runtime:box', tags: [] })).toEqual([
      'there',
      'box-team'
    ])
  })

  it('stops at a group that is its own ancestor', () => {
    const index = buildInheritedTagIndex(
      [],
      [
        group('a', { parentGroupId: 'b', tags: ['a'] }),
        group('b', { parentGroupId: 'a', tags: ['b'] })
      ]
    )
    expect(index.inheritedFromGroup('a').map((tag) => tag.name)).toEqual(['a', 'b'])
  })

  it('keeps a row whose host reports no tags unknown unless it inherits one', () => {
    const index = buildInheritedTagIndex([repo('api', { tags: ['service'] }), repo('web')], [])
    expect(index.tagsOfWorktree({ repoId: 'web' })).toBeUndefined()
    expect(index.tagsOfWorktree({ repoId: 'api' })).toEqual(['service'])
    expect(matchingTags(undefined, undefined)).toBeUndefined()
  })
})
