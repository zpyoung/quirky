import { describe, expect, it } from 'vitest'
import { createEditorTabsStore } from './editor-slice-test-harness'
import { openRepoFile } from './editor-tab-fixture'
import { makeWorktree, TEST_REPO } from './worktrees-slice-test-fixtures'
import { getDefaultSettings } from '../../../../shared/constants'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance
} from '@/lib/editor-file-operation-owner'

const FOLDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const FOLDER_KEY = `folder:${FOLDER_ID}`
const LOCAL_ROUTE = { executionHostId: 'local', runtimeEnvironmentId: null }

const localSettings = () => ({
  ...getDefaultSettings('/tmp/quirky-test'),
  activeRuntimeEnvironmentId: null
})

describe('editor tabs retain their captured file owner', () => {
  it.each([
    { hostId: 'local', runtimeEnvironmentId: null },
    { hostId: 'runtime:wsl', runtimeEnvironmentId: 'wsl' },
    { hostId: 'ssh:linux', runtimeEnvironmentId: null },
    { hostId: 'ssh:linux', runtimeEnvironmentId: 'wsl' }
  ] as const)('keeps $hostId via $runtimeEnvironmentId while another host is focused', (owner) => {
    const store = createEditorTabsStore()
    store.setState({
      repos: [{ ...TEST_REPO, id: 'repo-1', path: '/repo', executionHostId: owner.hostId }],
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({
            id: 'wt-1',
            repoId: 'repo-1',
            path: '/repo',
            hostId: owner.hostId,
            ...(owner.runtimeEnvironmentId
              ? { runtimeOwnerEnvironmentId: owner.runtimeEnvironmentId }
              : {})
          })
        ]
      },
      activeWorktreeId: 'wt-1',
      activeWorkspaceExecutionHostId: 'runtime:mac',
      sshConnectionStates: new Map(),
      sshStateByEnvironment: new Map()
    })

    openRepoFile(store, 'file.ts')

    const file = store.getState().openFiles[0]
    expect(file?.operationProvenance?.generation.route).toEqual({
      executionHostId: owner.hostId,
      runtimeEnvironmentId: owner.runtimeEnvironmentId
    })
    expect(
      store.getState().unifiedTabsByWorktree['wt-1']?.find((tab) => tab.entityId === file?.id)
        ?.executionHostId
    ).toBe(owner.hostId)
  })
})

const captureProvenance = (store: ReturnType<typeof createEditorTabsStore>, workspace: string) =>
  captureEditorFileOperationProvenance(store.getState(), workspace, undefined, false)
const captureRoute = (store: ReturnType<typeof createEditorTabsStore>, workspace: string) =>
  captureProvenance(store, workspace).generation.route

describe('editor owners ignore unrelated workspace focus', () => {
  it('captures an unstamped local worktree independently of the focused host', () => {
    const store = createEditorTabsStore()
    store.setState({
      repos: [{ ...TEST_REPO, id: 'repo-1', path: '/repo' }],
      worktreesByRepo: {
        'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo' })]
      },
      activeWorkspaceExecutionHostId: 'runtime:mac',
      settings: localSettings()
    })

    expect(captureRoute(store, 'wt-1')).toEqual(LOCAL_ROUTE)
  })

  function folderStore() {
    const store = createEditorTabsStore()
    store.setState({
      activeWorktreeId: FOLDER_KEY,
      settings: localSettings(),
      folderWorkspaces: [
        {
          id: FOLDER_ID,
          projectGroupId: 'group',
          name: 'Folder',
          folderPath: '/folder',
          connectionId: null,
          executionHostId: 'local',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      projectGroups: [
        {
          id: 'group',
          name: 'Group',
          parentPath: null,
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          executionHostId: 'local',
          createdAt: 0,
          updatedAt: 0
        }
      ]
    })
    return store
  }

  it('captures a folder owner while another host is focused', () => {
    const store = folderStore()
    store.setState({ activeWorkspaceExecutionHostId: 'runtime:mac' })
    expect(captureRoute(store, FOLDER_KEY)).toEqual(LOCAL_ROUTE)
  })

  it('disambiguates same-id folders from catalog evidence and retains the captured owner', () => {
    const store = folderStore()
    const localFolder = store.getState().folderWorkspaces[0]
    if (!localFolder) {
      throw new Error('Missing folder fixture')
    }
    store.setState({
      folderWorkspaces: [localFolder, { ...localFolder, executionHostId: 'runtime:wsl' }],
      activeWorkspaceExecutionHostId: 'local'
    })
    const provenance = captureProvenance(store, FOLDER_KEY)
    expect(provenance.generation.route).toEqual(LOCAL_ROUTE)
    store.setState({ activeWorkspaceExecutionHostId: 'runtime:wsl' })
    expect(assertEditorFileOperationCurrent(store.getState(), FOLDER_KEY, provenance)).toEqual(
      provenance.generation.route
    )
    store.setState({ activeWorkspaceExecutionHostId: 'runtime:absent' })
    expect(() => captureProvenance(store, FOLDER_KEY)).toThrow('Reopen the file')
  })

  it('keeps a captured folder readable after focus changes but rejects an owner change', () => {
    const store = folderStore()
    const provenance = captureProvenance(store, FOLDER_KEY)
    store.setState({ activeWorkspaceExecutionHostId: 'runtime:mac' })
    expect(assertEditorFileOperationCurrent(store.getState(), FOLDER_KEY, provenance)).toEqual(
      provenance.generation.route
    )

    store.setState({
      folderWorkspaces: store.getState().folderWorkspaces.map((folder) => ({
        ...folder,
        executionHostId: 'runtime:wsl'
      }))
    })
    expect(() =>
      assertEditorFileOperationCurrent(store.getState(), FOLDER_KEY, provenance)
    ).toThrow('Reopen the file')
  })
})

// #25467: a project set up on this machine and on a paired server shares one repo id.
const FEATURE_PATH = '/local/repo-feature'
const FEATURE_WORKSPACE = `repo-1::${FEATURE_PATH}`

function sharedProjectStore(worktreeHostId: 'local' | undefined, localRepoStamped: boolean) {
  const store = createEditorTabsStore()
  store.setState({
    repos: [
      {
        ...TEST_REPO,
        id: 'repo-1',
        path: '/local/repo',
        ...(localRepoStamped ? { executionHostId: 'local' as const } : {})
      },
      { ...TEST_REPO, id: 'repo-1', path: '/remote/repo', executionHostId: 'runtime:paired-mac' }
    ],
    worktreesByRepo: {
      'repo-1': [
        makeWorktree({
          id: FEATURE_WORKSPACE,
          repoId: 'repo-1',
          path: FEATURE_PATH,
          ...(worktreeHostId ? { hostId: worktreeHostId } : {})
        })
      ]
    },
    activeWorktreeId: FEATURE_WORKSPACE,
    activeWorkspaceExecutionHostId: worktreeHostId ?? null,
    // The paired server is the focused environment, as when it is the default for new projects.
    settings: {
      ...getDefaultSettings('/tmp/quirky-test'),
      activeRuntimeEnvironmentId: 'paired-mac'
    },
    sshConnectionStates: new Map(),
    sshStateByEnvironment: new Map()
  })
  return store
}

function openFeatureFile(
  store: ReturnType<typeof sharedProjectStore>,
  patch: { runtimeEnvironmentId?: string } = {}
) {
  openRepoFile(store, 'file.ts', {
    filePath: `${FEATURE_PATH}/file.ts`,
    worktreeId: FEATURE_WORKSPACE,
    ...patch
  })
  return store.getState().openFiles[0]
}

describe('editor tabs of a local worktree in a project shared with a paired host', () => {
  it.each([
    { hostId: 'local' as const, localRepoStamped: true },
    { hostId: undefined, localRepoStamped: true },
    { hostId: undefined, localRepoStamped: false }
  ])(
    'binds to this machine, not the focused paired host (worktree host $hostId, local repo stamped $localRepoStamped)',
    ({ hostId, localRepoStamped }) => {
      const store = sharedProjectStore(hostId, localRepoStamped)
      const file = openFeatureFile(store)
      expect(file?.runtimeEnvironmentId ?? null).toBeNull()
      expect(file?.operationProvenance?.generation.route).toEqual(LOCAL_ROUTE)
      expect(file?.id).not.toContain('paired-mac')
    }
  )
})

describe('an editor tab already bound to a host that does not know its workspace', () => {
  it('still closes', () => {
    const store = sharedProjectStore(undefined, true)
    const file = openFeatureFile(store, { runtimeEnvironmentId: 'stale-local-runtime' })
    expect(file?.runtimeEnvironmentId).toBe('stale-local-runtime')
    store.getState().closeFile(file!.id)
    expect(store.getState().openFiles).toEqual([])
    expect(
      (store.getState().unifiedTabsByWorktree[FEATURE_WORKSPACE] ?? []).filter(
        (tab) => tab.contentType === 'editor'
      )
    ).toEqual([])
  })
})
