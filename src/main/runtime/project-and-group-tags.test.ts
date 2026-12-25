import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectGroupUpdate, RepoUpdate } from '../../shared/rpc-contract/repo-params'
import type { Repo } from '../../shared/repo-types'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { buildInheritedTagIndex } from '../../shared/worktree-tags/inherited-tags'
import type { Store } from '../persistence'
import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'
import { RuntimeRepositorySettingsController } from './runtime-repository-settings-controller'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const API: Repo = {
  id: 'api',
  path: '/work/api',
  displayName: 'API',
  badgeColor: '#111111',
  addedAt: 1,
  kind: 'git'
}
const FEATURE = hostWorktreeTarget({ id: 'api::/work/api-feature', hostId: 'local' })
const FIX = hostWorktreeTarget({ id: 'api::/work/api-fix', hostId: 'local' })

function repoOf(store: Store): Repo {
  const repo = store.getRepos().find((entry) => entry.id === API.id)
  if (!repo) {
    throw new Error('the fixture project is gone')
  }
  return repo
}

function createFixture() {
  const store = createStore()
  store.addRepo({ ...API })
  store.setWorktreeMeta(FEATURE, { tags: ['mine'] })
  store.setWorktreeMeta(FIX, { displayName: 'fix' })
  const resolveRepo = async (): Promise<Repo> => repoOf(store)
  const notifyReposChanged = vi.fn()
  const groups = new RuntimeProjectGroupController({
    getStore: () => store,
    resolveRepo,
    notifyReposChanged,
    resolveFolderConnectionId: () => null,
    teardownFolderWorkspacePtys: vi.fn(),
    cleanupRemovedFolderWorkspaceState: vi.fn(),
    sleepFolderWorkspace: vi.fn(async () => ({ worktreeId: 'w' }))
  })
  const settings = new RuntimeRepositorySettingsController({
    getStore: () => store,
    resolveRepo,
    forgetTerminalTopology: vi.fn(),
    invalidateResolvedWorktrees: vi.fn(),
    invalidateWorktreeScan: vi.fn(),
    notifyReposChanged
  })
  const tagsOf = (target: typeof FEATURE): readonly string[] | undefined =>
    buildInheritedTagIndex(store.getRepos(), store.getProjectGroups()).tagsOfWorktree({
      repoId: API.id,
      hostId: 'local',
      tags: store.getWorktreeMeta(target.id)?.tags ?? []
    })
  return { store, groups, settings, tagsOf, notifyReposChanged }
}

describe('project and project group tags', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'quirky-project-tags-'))
  })
  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('tags a project for all its worktrees, through a restart, without writing to them', async () => {
    const { store, settings, tagsOf, notifyReposChanged } = createFixture()
    await settings.update('id:api', { addTags: ['Service'] })
    expect(repoOf(store).tags).toEqual(['Service'])
    expect(notifyReposChanged).toHaveBeenCalled()
    expect(store.listWorktreeTags().map((tag) => tag.name)).toContain('Service')
    expect(tagsOf(FEATURE)).toEqual(['mine', 'Service'])
    expect(tagsOf(FIX)).toEqual(['Service'])
    expect(store.getWorktreeMeta(FEATURE.id)?.tags).toEqual(['mine'])
    expect(store.getWorktreeMeta(FIX.id)?.tags).toBeUndefined()

    await settings.update('id:api', { removeTags: ['service'] })
    expect(repoOf(store)).not.toHaveProperty('tags')
    expect(tagsOf(FEATURE)).toEqual(['mine'])

    await settings.update('id:api', { addTags: ['service'] })
    store.flush()
    expect(repoOf(createStore()).tags).toEqual(['Service'])
  })

  it('swaps only the inherited tags when a project moves between groups or its group is removed', async () => {
    const { store, groups, settings, tagsOf } = createFixture()
    const team = await groups.createGroup({ name: 'Team' })
    const ops = await groups.createGroup({ name: 'Ops' })
    await groups.updateGroup(team.id, { addTags: ['backend'] })
    await groups.updateGroup(ops.id, { addTags: ['on-call'] })
    await settings.update('id:api', { addTags: ['service'] })

    await groups.moveProject('id:api', team.id)
    expect(tagsOf(FEATURE)).toEqual(['mine', 'service', 'backend'])
    await groups.moveProject('id:api', ops.id)
    expect(tagsOf(FEATURE)).toEqual(['mine', 'service', 'on-call'])

    store.deleteProjectGroup(ops.id)
    expect(tagsOf(FEATURE)).toEqual(['mine', 'service'])
    expect(repoOf(store).tags).toEqual(['service'])
    expect(store.getWorktreeMeta(FEATURE.id)?.tags).toEqual(['mine'])
  })

  it('renames and deletes a tag on projects and groups along with the workspaces', async () => {
    const { store, groups, settings } = createFixture()
    const team = await groups.createGroup({ name: 'Team' })
    await groups.updateGroup(team.id, { addTags: ['mine'] })
    await settings.update('id:api', { addTags: ['mine'] })
    const groupTags = (): string[] | undefined =>
      store.getProjectGroups().find((group) => group.id === team.id)?.tags

    store.updateWorktreeTag('mine', { newName: 'ours' })
    expect([repoOf(store).tags, groupTags(), store.getWorktreeMeta(FEATURE.id)?.tags]).toEqual([
      ['ours'],
      ['ours'],
      ['ours']
    ])

    store.deleteWorktreeTag('ours')
    expect(repoOf(store).tags).toBeUndefined()
    expect(groupTags()).toBeUndefined()
  })

  it('leaves the catalog alone when the group to tag is gone', async () => {
    const { store, groups } = createFixture()
    await expect(groups.updateGroup('gone', { addTags: ['ghost'] })).resolves.toBeNull()
    expect(store.listWorktreeTags().map((tag) => tag.name)).not.toContain('ghost')
  })

  it('accepts tag edits only as additions and removals', () => {
    const repo = RepoUpdate.parse({ repo: 'id:api', updates: { tags: ['x'], addTags: ['y'] } })
    expect(repo.updates).toMatchObject({ addTags: ['y'] })
    expect(repo.updates).not.toHaveProperty('tags')
    const group = ProjectGroupUpdate.parse({ groupId: 'g', updates: { tags: ['x'] } })
    expect(group.updates).not.toHaveProperty('tags')
  })
})
