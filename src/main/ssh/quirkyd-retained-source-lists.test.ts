import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../shared/execution-host'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project-group-types'
import type { ProjectHostSetup } from '../../shared/project-types'
import type { Repo } from '../../shared/repo-types'
import type { SshTarget } from '../../shared/ssh-types'
import type { Store } from '../persistence'
import { quirkydMigrationCutoverJournalDirectory } from './quirkyd-migration-cutover-journal'
import {
  quirkydMigrationCutoverFixture,
  seedQuirkydMigrationJournal
} from './quirkyd-migration-cutover-fixture'
import { wslMoveCutoverFixture } from '../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import {
  loadWslMoveFence,
  resetWslMoveFenceForTests
} from '../persistence/moving-wsl-projects/wsl-move-scope-guard'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => userData.dir })
}))

const { visibleSessionHostIds } = await import('./quirkyd-retained-source-session')
const {
  isFrozenQuirkydSourceSessionPartition,
  visibleFolderWorkspaces,
  visibleProjectGroups,
  visibleProjectHostSetups,
  visibleRepos
} = await import('./quirkyd-retained-source')

const FENCED: SshTarget = {
  id: 'ssh-box',
  label: 'Box',
  host: 'box.example.com',
  port: 22,
  username: 'me',
  generation: 2,
  quirkydFence: { environmentId: 'env-1' }
}

function group(id: string, connectionId: string | null): ProjectGroup {
  return {
    id,
    name: id,
    parentPath: '/srv',
    parentGroupId: null,
    connectionId,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  }
}

function folderWorkspace(id: string): FolderWorkspace {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lists read only the id and owner fields.
  return {
    id,
    name: id,
    folderPath: `/srv/${id}`,
    projectGroupId: 'source-group',
    connectionId: FENCED.id
  } as FolderWorkspace
}

const sourceRepo: Repo = {
  id: 'repo-1',
  path: '/srv/app',
  displayName: 'App',
  badgeColor: '#737373',
  addedAt: 1,
  kind: 'git',
  connectionId: FENCED.id
}

function catalog(
  targets: SshTarget[],
  { repos = [sourceRepo], folders = [] }: { repos?: Repo[]; folders?: FolderWorkspace[] } = {}
): Store {
  const groups = [group('source-group', FENCED.id), group('local-group', null)]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lists read only these four getters.
  return {
    getSshTargets: () => targets,
    getRepos: () => repos,
    getProjectGroups: () => groups,
    getFolderWorkspaces: () => folders
  } as unknown as Store
}

describe('lists while a converted host keeps its source rows', () => {
  beforeEach(() => {
    userData.dir = mkdtempSync(join(tmpdir(), 'quirkyd-retained-lists-'))
    seedQuirkydMigrationJournal(userData.dir, {
      ...quirkydMigrationCutoverFixture('m-0', FENCED.id, { repositoryIds: ['repo-1'] }),
      phase: 'destination-committed'
    })
  })
  afterEach(() => rmSync(userData.dir, { recursive: true, force: true }))

  it('shows every row of a fenced host no journal explains, as after an empty-host deploy', () => {
    const emptyDeploy = mkdtempSync(join(tmpdir(), 'quirkyd-retained-lists-'))
    try {
      // An older build added these after the deploy; no move owns them, so they stay visible.
      expect(visibleProjectGroups(catalog([FENCED]), () => emptyDeploy)).toHaveLength(2)
    } finally {
      rmSync(emptyDeploy, { recursive: true, force: true })
    }
  })

  it('hides the host own project groups, but not a local group', () => {
    expect(visibleProjectGroups(catalog([FENCED])).map((entry) => entry.id)).toEqual([
      'local-group'
    ])
  })

  it('hides only what a move took, whatever an older build marked the host with', () => {
    const marked = { ...FENCED, quirkydFence: { environmentId: 'env-1', sourceChangedAt: 'x' } }
    const added: Repo = { ...sourceRepo, id: 'repo-2', path: '/srv/tool' }
    const store = catalog([marked], { repos: [sourceRepo, added] })
    expect(visibleRepos(store).map((entry) => entry.id)).toEqual(['repo-2'])
  })

  it('takes linked and kept rows of every move into account, but no unfinished one', () => {
    seedQuirkydMigrationJournal(userData.dir, {
      ...quirkydMigrationCutoverFixture('m-1', FENCED.id),
      phase: 'destination-committed',
      supersedesMigrationId: 'm-0',
      linkedRepositoryIds: ['repo-2'],
      keptRepositoryIds: ['repo-3']
    })
    seedQuirkydMigrationJournal(userData.dir, {
      ...quirkydMigrationCutoverFixture('m-2', FENCED.id, { repositoryIds: ['repo-4'] }),
      phase: 'destination-staged',
      supersedesMigrationId: 'm-1'
    })
    const repos = ['repo-1', 'repo-2', 'repo-3', 'repo-4'].map((id) => ({ ...sourceRepo, id }))
    const store = catalog([FENCED], { repos })
    expect(visibleRepos(store).map((entry) => entry.id)).toEqual(['repo-4'])
  })

  it('hides a moved folder workspace and keeps one no move took', () => {
    seedQuirkydMigrationJournal(userData.dir, {
      ...quirkydMigrationCutoverFixture('m-0', FENCED.id, { folderWorkspaceIds: ['moved'] }),
      phase: 'destination-committed'
    })
    const store = catalog([FENCED], { folders: ['moved', 'added'].map(folderWorkspace) })
    expect(visibleFolderWorkspaces(store).map((entry) => entry.id)).toEqual(['added'])
  })

  it('hides every row of the host when its journal cannot be read', () => {
    writeFileSync(join(quirkydMigrationCutoverJournalDirectory(userData.dir), 'm-0.json'), '{')
    expect(visibleRepos(catalog([FENCED]))).toEqual([])
  })

  it('shows them until the migration commits, while freezing the session from the fence on', () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'quirkyd-retained-lists-'))
    try {
      const cutover = quirkydMigrationCutoverFixture('m-1', FENCED.id)
      seedQuirkydMigrationJournal(userDataPath, cutover)
      const store = catalog([FENCED])
      const lookup = { getSshTarget: () => FENCED }
      expect(visibleProjectGroups(store, () => userDataPath)).toHaveLength(2)
      expect(isFrozenQuirkydSourceSessionPartition(lookup, 'ssh:ssh-box')).toBe(true)
      seedQuirkydMigrationJournal(userDataPath, {
        ...cutover,
        phase: 'destination-committed'
      })
      expect(visibleProjectGroups(store, () => userDataPath)).toHaveLength(1)
      expect(isFrozenQuirkydSourceSessionPartition(lookup, 'local')).toBe(false)
    } finally {
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })

  it('leaves the hidden host session out of the partition census', () => {
    const hostIds: ExecutionHostId[] = ['local', 'ssh:ssh-box', 'ssh:other', 'runtime:env-1']
    expect(visibleSessionHostIds(catalog([FENCED]), hostIds)).toEqual([
      'local',
      'ssh:other',
      'runtime:env-1'
    ])
    // a fenced move that has not committed still shows its repos, so their session stays too
    const inFlight = mkdtempSync(join(tmpdir(), 'quirkyd-retained-lists-'))
    try {
      seedQuirkydMigrationJournal(inFlight, quirkydMigrationCutoverFixture('m-1', FENCED.id))
      expect(visibleSessionHostIds(catalog([FENCED]), hostIds, () => inFlight)).toEqual(hostIds)
    } finally {
      rmSync(inFlight, { recursive: true, force: true })
    }
  })
})

function setup(id: string, hostId: ExecutionHostId, repoId: string): ProjectHostSetup {
  return {
    id,
    projectId: 'github:acme/app',
    hostId,
    repoId,
    path: '/srv/app',
    displayName: 'App',
    setupState: repoId ? 'ready' : 'not-set-up',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  }
}

describe('project host setups of a converted host', () => {
  const localRepo: Repo = { ...sourceRepo, id: 'repo-local', path: '/work/app' }
  delete localRepo.connectionId
  const setups = [
    setup('repo-1', 'ssh:ssh-box', 'repo-1'),
    setup('placeholder', 'ssh:ssh-box', ''),
    setup('repo-local', 'local', 'repo-local')
  ]
  type SetupCatalog = Parameters<typeof visibleProjectHostSetups>[0]
  const catalogOf = (targets: SshTarget[], repos: Repo[], rows = setups): SetupCatalog => ({
    getSshTargets: () => targets,
    getRepos: () => repos,
    getProjectGroups: () => [],
    getFolderWorkspaces: () => [],
    getProjectHostSetups: () => rows
  })
  const store = (targets: SshTarget[]): SetupCatalog => catalogOf(targets, [sourceRepo, localRepo])
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'quirkyd-retained-setups-'))
    userData.dir = dir
    seedQuirkydMigrationJournal(dir, {
      ...quirkydMigrationCutoverFixture('m-0', FENCED.id, { repositoryIds: ['repo-1'] }),
      phase: 'destination-committed'
    })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  // #30859: the server lists its own setup under the same id, so ours made every host show twice.
  it('hides the setups the hidden source rows own, and keeps local ones', () => {
    expect(visibleProjectHostSetups(store([FENCED])).map((entry) => entry.id)).toEqual([
      'repo-local'
    ])
  })

  it('hides a folder-only host placeholder even when no repo row is hidden', () => {
    const folderOnly = catalogOf([FENCED], [localRepo], setups.slice(1))
    expect(visibleProjectHostSetups(folderOnly).map((entry) => entry.id)).toEqual(['repo-local'])
  })

  it('hides the local setup of a project a WSL move took, by its repo row alone', () => {
    loadWslMoveFence(dir)
    try {
      seedWslMoveCutover(
        dir,
        wslMoveCutoverFixture('move-1', 'destination-committed', {}, { repoIds: ['repo-local'] })
      )
      // No SSH host is fenced here, so only the repo-row match can drop the setup.
      expect(visibleProjectHostSetups(store([])).map((entry) => entry.id)).toEqual([
        'repo-1',
        'placeholder'
      ])
    } finally {
      resetWslMoveFenceForTests()
    }
  })
})
