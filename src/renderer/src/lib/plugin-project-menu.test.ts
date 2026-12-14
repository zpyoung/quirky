import { expect, it } from 'vitest'
import { hasPluginGroupMember } from './plugin-project-menu'

it('uses only approved local members including nested folders after a group move', () => {
  const catalog = {
    repos: [],
    projectGroups: [
      { id: 'design', parentGroupId: null },
      { id: 'nested', parentGroupId: 'design' },
      { id: 'elsewhere', parentGroupId: null }
    ],
    folderWorkspaces: [
      { id: 'private', projectGroupId: 'design' },
      { id: 'shared', projectGroupId: 'nested' },
      { id: 'paired', projectGroupId: 'design', executionHostId: 'runtime:remote' as const }
    ]
  }
  expect(hasPluginGroupMember(catalog, 'design', [])).toBe(false)
  expect(hasPluginGroupMember(catalog, 'design', ['folder:paired'])).toBe(false)
  expect(hasPluginGroupMember(catalog, 'nested', ['folder:private'])).toBe(false)
  expect(hasPluginGroupMember(catalog, 'design', ['folder:shared'])).toBe(true)
  catalog.projectGroups[1]!.parentGroupId = 'elsewhere'
  expect(hasPluginGroupMember(catalog, 'design', ['folder:shared'])).toBe(false)
  expect(hasPluginGroupMember(catalog, 'elsewhere', ['folder:shared'])).toBe(true)
})
