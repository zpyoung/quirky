// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { GITHUB_DRAFT_IMAGES_UPDATE_REQUIRED } from '../../../shared/github/draft-images'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../shared/protocol-version'
import { useTaskPageGitHubIssueCreation } from './use-task-page-github-issue-creation'
import { useTaskPageLinearIssueCreation } from './use-task-page-linear-issue-creation'
import type { TaskPageLinearProjectCreationModel } from './use-task-page-linear-project-creation'
import type { TaskPageWorkspaceActionsModel } from './use-task-page-workspace-actions'

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  localCall: vi.fn(),
  environmentCall: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ recordFeatureInteraction: vi.fn() }) }
}))

beforeEach(() => {
  vi.resetAllMocks()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      runtime: { call: mocks.localCall },
      runtimeEnvironments: { call: mocks.environmentCall }
    }
  })
})

describe('creating a GitHub issue when the request throws', () => {
  function renderGitHubCreation(body: string) {
    const setNewIssueSubmitting = vi.fn()
    const model = {
      newIssueTitle: 'Crash on launch',
      newIssueBody: body,
      newIssueLabels: [],
      newIssueAssignees: [],
      newIssueSubmitting: false,
      setNewIssueSubmitting,
      newIssueTargetRepo: { id: 'repo-1', path: '/remote/repo' },
      newIssueSourceContext: null,
      newIssueRuntimeTarget: { kind: 'environment', environmentId: 'older-server' },
      githubSourceWrite: { current: false }
    }
    const { result } = renderHook(() =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failed create reads only these fields.
      useTaskPageGitHubIssueCreation(model as unknown as TaskPageWorkspaceActionsModel)
    )
    return { create: result.current.handleCreateNewIssue, setNewIssueSubmitting }
  }

  function answerStatusAndDropCreate() {
    mocks.environmentCall.mockImplementation(async ({ method }: { method: string }) => {
      if (method !== 'status.get') {
        throw new Error('Remote server connection closed')
      }
      return {
        id: 'status',
        ok: true,
        result: {
          runtimeId: 'older-runtime',
          graphStatus: 'ready',
          runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
          minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
          capabilities: []
        },
        _meta: { runtimeId: 'older-runtime' }
      }
    })
  }

  it.each([
    {
      failure: 'a server too old for pasted images',
      body: '![Pasted image 1](data:image/png;base64,AAAA)',
      message: GITHUB_DRAFT_IMAGES_UPDATE_REQUIRED
    },
    {
      failure: 'a dropped connection',
      body: 'Steps to reproduce',
      message: 'Remote server connection closed'
    }
  ])('tells the user about $failure and re-enables the form', async ({ body, message }) => {
    answerStatusAndDropCreate()
    const { create, setNewIssueSubmitting } = renderGitHubCreation(body)

    await create()

    expect(mocks.toastError.mock.calls).toEqual([[message]])
    expect(setNewIssueSubmitting).toHaveBeenLastCalledWith(false)
  })
})

describe('creating a Linear issue when the login has expired', () => {
  function renderLinearCreation() {
    const setNewLinearIssueSubmitting = vi.fn()
    const providerRuntimeContextKeyRef = { current: 'local' }
    const model = {
      settings: null,
      providerRuntimeContextKey: 'local',
      providerRuntimeContextKeyRef,
      linearTaskSourceContext: null,
      selectedLinearProject: null,
      newLinearIssueTitle: 'Crash on launch',
      newLinearIssueBody: '',
      newLinearIssueSubmitting: false,
      setNewLinearIssueSubmitting,
      newLinearIssueStateId: null,
      newLinearIssueAssigneeId: null,
      newLinearIssuePriority: 0,
      newLinearIssueProjectId: null,
      newLinearIssueLabelIds: [],
      newLinearIssueTargetTeam: { id: 'team-1', workspaceId: 'workspace-1' }
    }
    const { result } = renderHook(() =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failed create reads only these fields.
      useTaskPageLinearIssueCreation(model as unknown as TaskPageLinearProjectCreationModel)
    )
    return {
      create: result.current.handleCreateNewLinearIssue,
      providerRuntimeContextKeyRef,
      setNewLinearIssueSubmitting
    }
  }

  beforeEach(() => {
    mocks.localCall.mockResolvedValue({
      id: 'create',
      ok: false,
      error: { code: 'runtime_error', message: 'Authentication required' },
      _meta: { runtimeId: 'local-runtime' }
    })
  })

  it('tells the user and re-enables the form', async () => {
    const { create, setNewLinearIssueSubmitting } = renderLinearCreation()

    await create()

    expect(mocks.toastError.mock.calls).toEqual([['Authentication required']])
    expect(setNewLinearIssueSubmitting).toHaveBeenLastCalledWith(false)
  })

  it('stays quiet once the page has moved to another host', async () => {
    const { create, providerRuntimeContextKeyRef } = renderLinearCreation()

    const creating = create()
    providerRuntimeContextKeyRef.current = 'runtime:other'
    await creating

    expect(mocks.localCall).toHaveBeenCalledOnce()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})
