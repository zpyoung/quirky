import { describe, expect, it, vi } from 'vitest'
import { makeFolderWorkspace, makeWorktree } from '@/store/slices/worktrees-slice-test-fixtures'
import { resolveAiVaultSessionLaunchTarget } from '@/components/right-sidebar/ai-vault-session-launch-target'
import {
  buildAiVaultResumeCopyCommandForWorktree,
  buildAiVaultResumeStartupForWorktree
} from './ai-vault-resume-command'
import type { ExecutionHostId } from '../../../shared/execution-host'

vi.mock('@/lib/new-workspace', () => ({ CLIENT_PLATFORM: 'darwin' }))
vi.mock('@/lib/renderer-app-platform', () => ({ getRendererAppPlatform: () => 'darwin' }))

type State = Parameters<typeof buildAiVaultResumeStartupForWorktree>[0]['state']
const macFile = '/Users/example/.gemini/antigravity-ide/brain/copied-id/transcript_full.jsonl'
const linuxFile = '/home/example/.gemini/antigravity-ide/brain/copied-id/transcript_full.jsonl'

function stateFor(host: ExecutionHostId): State {
  const worktree = makeWorktree({
    id: 'repo::workspace',
    repoId: 'repo',
    hostId: host,
    path: '/Users/example/project'
  })
  return {
    activeRepoId: 'repo',
    activeWorktreeId: worktree.id,
    folderWorkspaces: [],
    projectGroups: [],
    settings: null,
    repos: [
      {
        id: 'repo',
        path: worktree.path,
        displayName: 'project',
        badgeColor: '',
        addedAt: 0,
        projectGroupId: 'group-1',
        executionHostId: host
      }
    ],
    projects: [
      {
        id: 'repo',
        displayName: 'project',
        badgeColor: '',
        sourceRepoIds: ['repo'],
        createdAt: 0,
        updatedAt: 0
      }
    ],
    worktreesByRepo: { repo: [worktree] }
  }
}

const cases = [
  { source: 'local', target: 'local', file: macFile, allowed: true },
  { source: 'local', target: 'ssh:other', file: macFile, allowed: false },
  { source: 'ssh:owner', target: 'ssh:other', file: linuxFile, allowed: false },
  { source: 'ssh:owner', target: 'local', file: linuxFile, allowed: false },
  { source: 'ssh:owner', target: 'ssh:owner', file: linuxFile, allowed: true },
  { source: 'runtime:owner', target: 'runtime:other', file: linuxFile, allowed: false },
  { source: 'runtime:owner', target: 'runtime:owner', file: linuxFile, allowed: true }
] as const

describe('Antigravity transcript reference ownership', () => {
  it.each(cases)('confines $file from $source to $target', ({ source, target, file, allowed }) => {
    const state = stateFor(target)
    const session = {
      agent: 'antigravity' as const,
      sessionId: 'copied-id',
      cwd: null,
      codexHome: null,
      executionHostId: source,
      executionHostPlatform: target === 'local' ? ('darwin' as const) : ('linux' as const),
      filePath: file
    }
    const launch = resolveAiVaultSessionLaunchTarget({
      sessionFilePath: file,
      sessionExecutionHostId: source,
      activeWorktreeId: state.activeWorktreeId,
      targetState: state
    })
    expect(launch.status).toBe(allowed ? 'ready' : 'unsupported')
    for (const build of [
      buildAiVaultResumeStartupForWorktree,
      buildAiVaultResumeCopyCommandForWorktree
    ]) {
      if (!allowed) {
        expect(() => build({ state, session })).toThrow('different execution host')
      } else {
        const result = build({ state, session })
        const command = typeof result === 'string' ? result : result.command
        expect(command).toContain('--prompt-interactive')
        expect(command).not.toContain('--conversation')
      }
    }
  })

  function launchStatus(
    state: State,
    sessionFilePath: string,
    sessionExecutionHostId: ExecutionHostId,
    targetWorktreeId?: string
  ): string {
    return resolveAiVaultSessionLaunchTarget({
      sessionFilePath,
      sessionExecutionHostId,
      activeWorktreeId: state.activeWorktreeId,
      targetWorktreeId,
      targetState: state
    }).status
  }

  it('applies the same confinement to folder workspaces', () => {
    const state = stateFor('local')
    state.activeRepoId = null
    state.repos = []
    state.projects = []
    state.activeWorktreeId = 'folder:folder-1'
    state.folderWorkspaces = [makeFolderWorkspace({ folderPath: '/Users/example/folder' })]
    expect(launchStatus(state, macFile, 'local')).toBe('ready')
    expect(launchStatus(state, linuxFile, 'ssh:owner')).toBe('unsupported')
  })

  it('keeps an SSH folder workspace on its own host', () => {
    const state = stateFor('local')
    state.activeWorktreeId = 'folder:folder-1'
    state.folderWorkspaces = [
      makeFolderWorkspace({
        folderPath: '/Users/example/project/folder',
        executionHostId: 'ssh:owner'
      })
    ]
    expect(launchStatus(state, linuxFile, 'ssh:owner')).toBe('ready')
    expect(launchStatus(state, macFile, 'local')).toBe('unsupported')
  })

  it('reads the target folder owner while another repo is active', () => {
    const state = stateFor('local')
    state.activeRepoId = 'unrelated'
    state.activeWorktreeId = 'unrelated::workspace'
    state.repos = [
      ...state.repos,
      {
        id: 'unrelated',
        path: '/Users/example/elsewhere',
        displayName: 'unrelated',
        badgeColor: '',
        addedAt: 0,
        executionHostId: 'ssh:owner'
      }
    ]
    state.folderWorkspaces = [makeFolderWorkspace({ folderPath: '/Users/example/project/folder' })]
    expect(launchStatus(state, macFile, 'local', 'folder:folder-1')).toBe('ready')
  })
})
