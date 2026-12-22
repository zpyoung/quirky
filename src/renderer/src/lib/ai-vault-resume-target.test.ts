import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import {
  canResumeAiVaultSessionOnTarget,
  getAiVaultResumeWorkspaceExecutionHostId,
  getAiVaultResumeRepoTargetStatus,
  getAiVaultResumeWorkspaceTargetStatus
} from './ai-vault-resume-target'
import { folderWorkspaceKey } from '../../../shared/workspace-scope'

type ResumeTargetState = Pick<
  AppState,
  'folderWorkspaces' | 'projectGroups' | 'repos' | 'worktreesByRepo'
>

function makeState(
  overrides: Partial<Record<keyof ResumeTargetState, unknown>>
): ResumeTargetState {
  return {
    folderWorkspaces: [],
    projectGroups: [],
    repos: [],
    worktreesByRepo: {},
    ...overrides
  } as unknown as ResumeTargetState
}

describe('ai vault session storage compatibility', () => {
  const hostSessionFile = '/Users/ada/.claude/projects/-Users-ada-repo/session-1.jsonl'

  it('allows host-stored sessions on local targets only', () => {
    expect(
      canResumeAiVaultSessionOnTarget({ sessionFilePath: hostSessionFile, targetStatus: 'local' })
    ).toBe(true)
    expect(
      canResumeAiVaultSessionOnTarget({ sessionFilePath: hostSessionFile, targetStatus: 'ssh' })
    ).toBe(false)
  })

  it('allows host-tagged SSH sessions only on the matching SSH target', () => {
    expect(
      canResumeAiVaultSessionOnTarget({
        sessionFilePath: '/home/ada/.codex/sessions/remote.jsonl',
        sessionExecutionHostId: 'ssh:dev-box',
        targetStatus: 'ssh',
        targetExecutionHostId: 'ssh:dev-box'
      })
    ).toBe(true)
    expect(
      canResumeAiVaultSessionOnTarget({
        sessionFilePath: '/home/ada/.codex/sessions/remote.jsonl',
        sessionExecutionHostId: 'ssh:dev-box',
        targetStatus: 'ssh',
        targetExecutionHostId: 'ssh:other-box'
      })
    ).toBe(false)
    expect(
      canResumeAiVaultSessionOnTarget({
        sessionFilePath: '/home/ada/.codex/sessions/remote.jsonl',
        sessionExecutionHostId: 'ssh:dev-box',
        targetStatus: 'local',
        targetExecutionHostId: 'local'
      })
    ).toBe(false)
    expect(
      canResumeAiVaultSessionOnTarget({
        sessionFilePath: '/home/ada/.codex/sessions/remote.jsonl',
        sessionExecutionHostId: 'ssh:dev-box',
        targetStatus: 'local'
      })
    ).toBe(false)
  })

  it('allows runtime sessions only on the matching runtime target', () => {
    expect(
      canResumeAiVaultSessionOnTarget({
        sessionFilePath: '/home/ada/.codex/sessions/remote.jsonl',
        sessionExecutionHostId: 'runtime:env-1',
        targetStatus: 'runtime',
        targetExecutionHostId: 'runtime:env-1'
      })
    ).toBe(true)
    expect(
      canResumeAiVaultSessionOnTarget({
        sessionFilePath: '/home/ada/.codex/sessions/remote.jsonl',
        sessionExecutionHostId: 'runtime:env-1',
        targetStatus: 'runtime',
        targetExecutionHostId: 'runtime:env-2'
      })
    ).toBe(false)
    expect(
      canResumeAiVaultSessionOnTarget({
        sessionFilePath: hostSessionFile,
        targetStatus: 'runtime',
        targetExecutionHostId: 'runtime:env-1'
      })
    ).toBe(false)
  })

  it('never allows unknown targets', () => {
    expect(
      canResumeAiVaultSessionOnTarget({ sessionFilePath: hostSessionFile, targetStatus: 'unknown' })
    ).toBe(false)
  })
})

describe('ai vault resume target ownership', () => {
  it('classifies local, SSH, runtime, and unknown repo owners', () => {
    expect(getAiVaultResumeRepoTargetStatus({ connectionId: null, executionHostId: 'local' })).toBe(
      'local'
    )
    expect(getAiVaultResumeRepoTargetStatus({ connectionId: 'ssh-1', executionHostId: null })).toBe(
      'ssh'
    )
    expect(
      getAiVaultResumeRepoTargetStatus({
        connectionId: null,
        executionHostId: 'runtime:env-1'
      })
    ).toBe('runtime')
    expect(getAiVaultResumeRepoTargetStatus(null)).toBe('unknown')
  })

  it('uses the composite worktree repo id when worktree discovery is incomplete', () => {
    expect(
      getAiVaultResumeWorkspaceTargetStatus(
        makeState({
          repos: [{ id: 'repo-1', connectionId: null, executionHostId: 'runtime:env-1' }]
        }),
        'repo-1::/repo/quirky'
      )
    ).toBe('runtime')
  })

  it('resolves explicit workspace keys through the target worktree owner', () => {
    expect(
      getAiVaultResumeWorkspaceTargetStatus(
        makeState({
          worktreesByRepo: {
            'repo-1': [{ id: 'repo-1::/repo/quirky', repoId: 'repo-1' }]
          },
          repos: [{ id: 'repo-1', connectionId: null, executionHostId: 'runtime:env-1' }]
        }),
        'worktree:repo-1::/repo/quirky'
      )
    ).toBe('runtime')
  })

  it('resolves explicit workspace keys through the target worktree host', () => {
    expect(
      getAiVaultResumeWorkspaceTargetStatus(
        makeState({
          worktreesByRepo: {
            'repo-1': [{ id: 'repo-1::/repo/quirky', repoId: 'repo-1', hostId: 'runtime:env-1' }]
          },
          repos: [{ id: 'repo-1', connectionId: 'ssh-1', executionHostId: 'ssh:ssh-1' }]
        }),
        'worktree:repo-1::/repo/quirky'
      )
    ).toBe('runtime')
  })

  it('resolves exact execution host ids for active workspaces', () => {
    const state = makeState({
      worktreesByRepo: {
        'repo-1': [{ id: 'repo-1::/repo/quirky', repoId: 'repo-1', hostId: 'ssh:ssh-1' }]
      },
      repos: [{ id: 'repo-1', connectionId: null, executionHostId: 'local' }]
    })

    expect(getAiVaultResumeWorkspaceExecutionHostId(state, 'repo-1::/repo/quirky')).toBe(
      'ssh:ssh-1'
    )
    expect(getAiVaultResumeWorkspaceExecutionHostId(state, 'worktree:repo-1::/repo/quirky')).toBe(
      'ssh:ssh-1'
    )
  })

  it('resolves local execution host ids for local workspaces', () => {
    expect(
      getAiVaultResumeWorkspaceExecutionHostId(
        makeState({
          worktreesByRepo: {
            'repo-1': [{ id: 'repo-1::/repo/quirky', repoId: 'repo-1' }]
          },
          repos: [{ id: 'repo-1', connectionId: null, executionHostId: 'local' }]
        }),
        'repo-1::/repo/quirky'
      )
    ).toBe('local')
  })

  it('supports folder workspaces owned by SSH project groups', () => {
    expect(
      getAiVaultResumeWorkspaceTargetStatus(
        makeState({
          folderWorkspaces: [
            {
              id: 'folder-1',
              projectGroupId: 'group-1',
              name: 'Platform',
              folderPath: '/repo/platform'
            }
          ],
          projectGroups: [{ id: 'group-1', connectionId: 'ssh-1' }]
        }),
        folderWorkspaceKey('folder-1')
      )
    ).toBe('ssh')
  })

  it('prefers runtime project-group ownership over stale SSH folder connection ids', () => {
    expect(
      getAiVaultResumeWorkspaceTargetStatus(
        makeState({
          folderWorkspaces: [
            {
              id: 'folder-1',
              projectGroupId: 'group-1',
              name: 'Platform',
              folderPath: '/repo/platform',
              connectionId: 'ssh-1'
            }
          ],
          projectGroups: [
            { id: 'group-1', connectionId: 'ssh-1', executionHostId: 'runtime:env-1' }
          ]
        }),
        folderWorkspaceKey('folder-1')
      )
    ).toBe('runtime')
  })

  it('treats mixed local and SSH folder workspace targets as unknown', () => {
    expect(
      getAiVaultResumeWorkspaceTargetStatus(
        makeState({
          folderWorkspaces: [
            {
              id: 'folder-1',
              projectGroupId: 'group-1',
              name: 'Platform',
              folderPath: '/repo/platform'
            }
          ],
          projectGroups: [{ id: 'group-1' }],
          repos: [
            { id: 'repo-local', path: '/repo/platform/web', connectionId: null },
            { id: 'repo-ssh', path: '/repo/platform/api', connectionId: 'ssh-1' }
          ]
        }),
        folderWorkspaceKey('folder-1')
      )
    ).toBe('unknown')
  })

  it('blocks mixed local and runtime folder workspace targets', () => {
    expect(
      getAiVaultResumeWorkspaceTargetStatus(
        makeState({
          folderWorkspaces: [
            {
              id: 'folder-1',
              projectGroupId: 'group-1',
              name: 'Platform',
              folderPath: '/repo/platform'
            }
          ],
          projectGroups: [{ id: 'group-1' }],
          repos: [
            { id: 'repo-local', path: '/repo/platform/web', connectionId: null },
            {
              id: 'repo-runtime',
              path: '/repo/platform/api',
              connectionId: null,
              executionHostId: 'runtime:env-1'
            }
          ]
        }),
        folderWorkspaceKey('folder-1')
      )
    ).toBe('runtime')
  })
})
