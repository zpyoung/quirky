import { describe, expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/constants'
import type { FolderWorkspace } from '../../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project-group-types'
import type { Repo } from '../../../shared/repo-types'
import { quirkydMigrationCutoverFixture } from '../../ssh/quirkyd-migration-cutover-fixture'
import { collectQuirkydMigrationSourceCatalog } from './quirkyd-source-catalog'
import { subtractQuirkydSourceCatalogState } from './quirkyd-source-catalog-subtraction'
import {
  quirkydSourceFolderWorkspaceIds,
  repoBelongsToQuirkydSource
} from './quirkyd-source-ownership'

const TARGET = 'ssh-box'

function repo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Repo {
  return { displayName: overrides.id, badgeColor: '#000', addedAt: 0, ...overrides }
}

function folder(
  overrides: Partial<FolderWorkspace> & Pick<FolderWorkspace, 'id'>
): FolderWorkspace {
  return {
    projectGroupId: 'group-folders',
    name: overrides.id,
    folderPath: '/home/ann/work',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

const group: ProjectGroup = {
  id: 'group-folders',
  name: 'Folders',
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}

function relayHostCatalog() {
  return {
    repos: [
      repo({ id: 'repo-app', path: '/home/ann/work/app', connectionId: TARGET }),
      repo({ id: 'repo-unified', path: '/srv/src/tool', executionHostId: `ssh:${TARGET}` }),
      repo({ id: 'repo-local', path: '/home/ann/local' })
    ],
    projectGroups: [group],
    folderWorkspaces: [
      // No connection of its own: the repo inside it places it.
      folder({ id: 'fw-inferred', folderPath: '/home/ann/work' }),
      folder({ id: 'fw-explicit', folderPath: '/elsewhere', connectionId: TARGET }),
      folder({ id: 'fw-local', folderPath: '/home/ann/local' }),
      folder({ id: 'fw-other', folderPath: '/home/ann/work', connectionId: 'ssh-other' })
    ]
  }
}

describe('quirkyd migration source ownership on an SSH host', () => {
  it('owns repos by either host spelling and folders the way the app attributes them', () => {
    const catalog = relayHostCatalog()
    expect(
      catalog.repos.filter((entry) => repoBelongsToQuirkydSource(entry, TARGET)).map(({ id }) => id)
    ).toEqual(['repo-app', 'repo-unified'])
    expect([...quirkydSourceFolderWorkspaceIds(catalog, TARGET)].sort()).toEqual([
      'fw-explicit',
      'fw-inferred'
    ])
  })

  it('exports exactly those rows', () => {
    const catalog = relayHostCatalog()
    const exported = collectQuirkydMigrationSourceCatalog(
      {
        getRepos: () => catalog.repos,
        getProjectGroups: () => catalog.projectGroups,
        getFolderWorkspaces: () => catalog.folderWorkspaces
      },
      { id: TARGET }
    )
    expect(exported.repositories.map(({ id }) => id)).toEqual(['repo-app', 'repo-unified'])
    expect(exported.folderWorkspaces.map(({ id }) => id).sort()).toEqual([
      'fw-explicit',
      'fw-inferred'
    ])
  })

  it('retires a folder owned through its repo even though the repo goes first', () => {
    const catalog = relayHostCatalog()
    const state = { ...getDefaultPersistedState('/home/ann'), ...catalog }
    const fixture = quirkydMigrationCutoverFixture('migration-1', TARGET)
    subtractQuirkydSourceCatalogState(state, {
      ...fixture.manifest,
      payload: {
        repositories: catalog.repos.slice(0, 2),
        projectGroups: [],
        folderWorkspaces: catalog.folderWorkspaces.slice(0, 2)
      }
    })
    expect(state.repos.map(({ id }) => id)).toEqual(['repo-local'])
    expect(state.folderWorkspaces.map(({ id }) => id)).toEqual(['fw-local', 'fw-other'])
  })
})
