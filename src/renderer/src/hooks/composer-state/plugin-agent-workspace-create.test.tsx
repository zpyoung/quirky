// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProvisionalLaunchArgs } from '@/lib/structured-agent-session-provisional-tab'
import type { WorktreeCreationRequest } from '@/lib/pending-worktree-creation'
import { projectHostSetupProjectionFromRepos } from '../../../../shared/project-host-setup-projection'
import { EMPTY_RETIRED_NAME_REGISTRY } from '../../../../shared/worktree/retired-name-registry'
import type { Repo } from '../../../../shared/repo-types'

const PI = 'pi-bolt-p0123456789'
const ISSUE_URL = 'https://github.com/fixture/repo/issues/42'

const mocks = vi.hoisted(() => ({
  runBackgroundWorktreeCreation: vi.fn<(request: WorktreeCreationRequest) => string>(),
  beginProvisionalLaunch: vi.fn<(args: ProvisionalLaunchArgs) => unknown>(),
  activateAndRevealFolderWorkspace: vi.fn<(id: string, options?: unknown) => unknown>()
}))

vi.mock('@/lib/worktree-creation-flow', () => ({
  runBackgroundWorktreeCreation: mocks.runBackgroundWorktreeCreation,
  beginBackgroundWorktreePreparation: () => 'staged',
  continueBackgroundWorktreeCreation: () => true
}))
vi.mock('@/lib/structured-agent-session-provisional-tab', () => ({
  beginStructuredAgentSessionProvisionalLaunch: mocks.beginProvisionalLaunch
}))
vi.mock('@/lib/worktree-activation', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  activateAndRevealFolderWorkspace: mocks.activateAndRevealFolderWorkspace
}))

import {
  makeFolderWorkspace,
  makeProjectGroup
} from '@/components/sidebar/folder-workspace-composer-submit-fixtures'
import { useAppStore } from '@/store'
import { useComposerState } from '../useComposerState'

const originalState = useAppStore.getState()
let originalApi: PropertyDescriptor | undefined

const linkedWorkItem = {
  provider: 'github' as const,
  type: 'issue' as const,
  number: 42,
  title: 'Fix export',
  url: ISSUE_URL
}

const gitRepo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'Project',
  badgeColor: '',
  addedAt: 0
}

beforeEach(() => {
  vi.clearAllMocks()
  originalApi = Object.getOwnPropertyDescriptor(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      preflight: { detectAgents: async () => [] },
      worktrees: {
        listRetiredNames: async () => EMPTY_RETIRED_NAME_REGISTRY,
        resolvePrBase: async () => null
      },
      gh: { repoSlug: async () => null, workItem: async () => null },
      gl: { projectSlug: async () => null },
      hooks: {
        check: async () => ({ hasHooks: false, hooks: null, mayNeedUpdate: false })
      }
    }
  })
  mocks.beginProvisionalLaunch.mockImplementation((args) => {
    args.beforeOpen?.()
    return { tab: null, sessionId: null, settlement: Promise.resolve({ kind: 'terminal' }) }
  })
  mocks.activateAndRevealFolderWorkspace.mockReturnValue({ primaryTabId: null })
  const projection = projectHostSetupProjectionFromRepos([gitRepo])
  useAppStore.setState({
    settings: null,
    repos: [gitRepo],
    projects: [...projection.projects],
    projectHostSetups: [...projection.setups],
    projectGroups: [],
    newWorkspaceDraft: null,
    worktreesByRepo: {},
    sparsePresetsByRepo: {}
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(originalState, true)
  if (originalApi) {
    Object.defineProperty(window, 'api', originalApi)
  } else {
    Reflect.deleteProperty(window, 'api')
  }
})

describe('a new workspace started on a plugin agent', () => {
  it('asks for a git worktree that opens as a chat, with no terminal startup', async () => {
    const composer = renderHook(() =>
      useComposerState({
        persistDraft: false,
        initialRepoId: gitRepo.id,
        initialName: 'plugin work',
        initialLinkedWorkItem: linkedWorkItem
      })
    )
    act(() => composer.result.current.cardProps.onNoteChange('Start with the tests'))

    await act(async () => composer.result.current.submitQuick(PI, { requestedSurface: 'chat' }))

    await waitFor(() => expect(mocks.runBackgroundWorktreeCreation).toHaveBeenCalledOnce())
    const [request] = mocks.runBackgroundWorktreeCreation.mock.calls[0]
    expect(request).toMatchObject({
      agent: PI,
      agentLaunchRoute: 'structured-native-chat',
      requestedSurface: 'chat',
      startupPlan: null,
      quickTelemetry: null,
      pendingFirstAgentMessageRename: false,
      note: 'Start with the tests'
    })
    expect(request).not.toHaveProperty('startup')
    expect(request.launchDraftPrompt ?? request.quickPrompt).toContain(ISSUE_URL)
    expect(request.launchDraftPrompt ?? request.quickPrompt).toContain('Start with the tests')
  })

  it('creates a folder workspace that opens as a chat, naming no agent in what is saved', async () => {
    const createFolderWorkspace = vi.fn(async () => makeFolderWorkspace())
    useAppStore.setState({
      projectGroups: [makeProjectGroup()],
      createFolderWorkspace,
      fetchFolderWorkspacePathStatus: async () => null
    })
    const composer = renderHook(() =>
      useComposerState({
        persistDraft: false,
        initialProjectGroupId: 'group-1',
        initialName: 'plugin work'
      })
    )
    act(() => composer.result.current.cardProps.onNoteChange('Start with the tests'))
    await waitFor(() => expect(composer.result.current.createDisabled).toBe(false))

    await act(async () => composer.result.current.submitQuick(PI, { requestedSurface: 'chat' }))

    expect(createFolderWorkspace).toHaveBeenCalledOnce()
    expect(createFolderWorkspace.mock.calls[0]).not.toContainEqual(
      expect.objectContaining({ createdWithAgent: expect.anything() })
    )
    expect(mocks.beginProvisionalLaunch).toHaveBeenCalledOnce()
    expect(mocks.beginProvisionalLaunch.mock.calls[0][0].plan).toMatchObject({
      agent: PI,
      route: 'structured-native-chat',
      requestedSurface: 'chat',
      prompt: 'Start with the tests'
    })
    expect(mocks.activateAndRevealFolderWorkspace).toHaveBeenCalledOnce()
    expect(mocks.activateAndRevealFolderWorkspace.mock.calls[0][1]).not.toHaveProperty('startup')
  })
})
