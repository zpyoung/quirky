import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repo-types'
import { projectHostSetupProjectionFromRepos } from '../../../../shared/project-host-setup-projection'
import { createUIStore } from '../../store/slices/ui-slice-test-harness'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../shared/project-section-grouping'
import {
  buildSettingsProjectList,
  getSettingsEntryHostSelection,
  getSettingsProjectHostRepo,
  getSettingsTargetHostSelection,
  type SettingsProject
} from './settings-project-list'

const gitRemoteIdentity = {
  canonicalKey: 'gitlab.com/acme/app',
  remoteName: 'origin',
  remoteUrl: 'git@gitlab.com:acme/app.git'
}

function makeRepo(id: string, path: string): Repo {
  return { id, path, displayName: id, badgeColor: '', addedAt: 0, gitRemoteIdentity }
}

const mainA = makeRepo('main-a', '/Users/me/projects/app-a')
const mainB = makeRepo('main-b', '/Users/me/projects/app-b')
const copyA = makeRepo('copy-a', '/Users/me/copies/app-a')

function pickRepo(
  store: ReturnType<typeof createUIStore>,
  entries: SettingsProject[],
  repo: Repo
): void {
  const target = getSettingsTargetHostSelection(entries, repo.id, 'local')
  if (!target) {
    throw new Error(`Missing Settings target for ${repo.id}`)
  }
  store
    .getState()
    .setSettingsProjectHostSelection(target.selectionKey, target.hostId, target.setupId)
}

function selectedRepo(store: ReturnType<typeof createUIStore>, repos: Repo[], repo: Repo): Repo {
  const entry = buildSettingsProjectList(repos).find((candidate) =>
    candidate.setups.some((setup) => setup.repoId === repo.id)
  )
  if (!entry) {
    throw new Error(`Missing Settings entry for ${repo.id}`)
  }
  const state = store.getState()
  const selection = getSettingsEntryHostSelection(
    entry,
    state.settingsProjectHostSelection,
    state.settingsProjectSetupSelection
  )
  const result = getSettingsProjectHostRepo(entry, repos, selection.hostId, selection.setupId)
  if (!result) {
    throw new Error(`Missing selected Settings repo for ${repo.id}`)
  }
  return result
}

describe('Settings project selection across local checkout regrouping', () => {
  it('keeps a newer checkout pick instead of an older project-level pick after removal', () => {
    const store = createUIStore()
    pickRepo(store, buildSettingsProjectList([mainA, copyA]), copyA)
    pickRepo(store, buildSettingsProjectList([mainA, mainB, copyA]), mainA)

    expect(selectedRepo(store, [mainA, copyA], mainA).path).toBe(mainA.path)
  })

  it('refreshes recency when the same checkout is picked again after a project pick', () => {
    const store = createUIStore()
    const split = buildSettingsProjectList([mainA, mainB, copyA])
    pickRepo(store, split, mainA)
    pickRepo(store, buildSettingsProjectList([mainA, copyA]), copyA)
    pickRepo(store, split, mainA)

    expect(selectedRepo(store, [mainA, copyA], mainA).path).toBe(mainA.path)
  })

  it('does not carry a sibling checkout pick into the remaining project', () => {
    const store = createUIStore()
    const split = buildSettingsProjectList([mainA, mainB, copyA])
    pickRepo(store, buildSettingsProjectList([mainA, copyA]), copyA)
    pickRepo(store, split, mainA)
    pickRepo(store, split, mainB)

    expect(selectedRepo(store, [mainA, mainB, copyA], mainA).path).toBe(mainA.path)
    expect(selectedRepo(store, [mainA, mainB, copyA], mainB).path).toBe(mainB.path)
    expect(selectedRepo(store, [mainA, copyA], mainA).path).toBe(mainA.path)
  })

  it('skips a removed setup and keeps the latest selection still in the entry', () => {
    const store = createUIStore()
    pickRepo(store, buildSettingsProjectList([mainA, mainB, copyA]), mainA)
    pickRepo(store, buildSettingsProjectList([mainA, copyA]), copyA)

    expect(selectedRepo(store, [mainA], mainA).path).toBe(mainA.path)
  })
})

describe('Settings provided local setup grouping', () => {
  it('keeps provided provisioned metadata aligned with the sidebar', () => {
    const provisioned = makeRepo('provisioned-copy', '/Users/me/projects/provisioned')
    const repos = [mainA, mainB, provisioned]
    const projection = projectHostSetupProjectionFromRepos(repos)
    const grouping = {
      projects: projection.projects,
      projectHostSetups: projection.setups.map((setup) =>
        setup.repoId === provisioned.id ? { ...setup, setupMethod: 'provisioned' as const } : setup
      )
    }
    const sidebarEntry = getProjectGroupingForRepo(
      provisioned.id,
      new Map(repos.map((repo) => [repo.id, repo])),
      buildProjectGroupingIndex(grouping)
    )
    const entries = buildSettingsProjectList(repos, grouping)
    const provisionedEntry = entries.find((entry) =>
      entry.setups.some((setup) => setup.repoId === provisioned.id)
    )

    expect(sidebarEntry.key).toBe(`project:${projection.projects[0].id}`)
    expect(entries.filter((entry) => entry.checkoutLabel !== undefined)).toHaveLength(2)
    expect(provisionedEntry?.checkoutLabel).toBeUndefined()
    expect(provisionedEntry?.selectionKey).toBe(projection.projects[0].id)
  })

  it('classifies same-host setups separately even when their repo ids match', () => {
    const twin = makeRepo(mainA.id, '/Users/me/copies/twin')
    const repos = [mainA, mainB, twin]
    const projection = projectHostSetupProjectionFromRepos(repos)
    const grouping = {
      projects: projection.projects,
      projectHostSetups: projection.setups.map((setup) =>
        setup.path === twin.path ? { ...setup, setupMethod: 'provisioned' as const } : setup
      )
    }
    const entries = buildSettingsProjectList(repos, grouping)

    expect(entries.find((entry) => entry.representativeRepoId === mainA.id)?.checkoutLabel).toBe(
      mainA.displayName
    )
  })
})
