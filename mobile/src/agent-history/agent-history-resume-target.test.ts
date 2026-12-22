import { describe, expect, it } from 'vitest'
import { resolveMobileAiVaultSessionResumeTarget } from './agent-history-resume-target'
import type { AiVaultSession } from '../../../src/shared/ai-vault-types'
import type { Worktree } from '../worktree/workspace-list-types'

function session(overrides: Partial<AiVaultSession> = {}): AiVaultSession {
  return {
    id: 'claude:1',
    executionHostId: 'local',
    agent: 'claude',
    sessionId: 'session-1',
    title: 'Resume target',
    cwd: '/Users/ada/repo/app',
    branch: null,
    model: null,
    filePath: '/Users/ada/.claude/session.jsonl',
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-06-29T00:00:00.000Z',
    messageCount: 2,
    totalTokens: 10,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null,
    ...overrides
  }
}

function worktree(overrides: Partial<Worktree> & { worktreeId: string; path: string }): Worktree {
  return {
    repoId: 'local-repo',
    repo: 'quirky',
    branch: 'main',
    displayName: overrides.worktreeId,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    ...overrides
  }
}

type ResumeArgs = Parameters<typeof resolveMobileAiVaultSessionResumeTarget>[0]

const repos = [
  { id: 'local-repo', path: '/Users/ada/repo', connectionId: null },
  { id: 'ssh-repo', path: '/home/ada/ssh-repo', connectionId: 'builder' },
  {
    id: 'runtime-repo',
    path: '/workspace/runtime',
    connectionId: null,
    executionHostId: 'runtime:devbox' as const
  }
]
const folderWorkspaces = [
  { id: 'folder-local', projectGroupId: 'group-local', folderPath: '/Users/ada/folder' },
  {
    id: 'folder-ssh',
    projectGroupId: 'group-local',
    folderPath: '/home/ada/folder',
    connectionId: 'folder-builder'
  },
  { id: 'folder-runtime', projectGroupId: 'group-runtime', folderPath: '/workspace/folder' }
]
const projectGroups = [
  { id: 'group-local', connectionId: null },
  { id: 'group-runtime', executionHostId: 'runtime:devbox' as const }
]

const WSL_TRANSCRIPT = '\\\\wsl.localhost\\Ubuntu\\home\\ada\\.claude\\projects\\app\\s.jsonl'
const REMOTE_TRANSCRIPT = '/home/ada/.claude/projects/app/s.jsonl'
const SSH_CWD = '/home/ada/ssh-repo/feature/src'
const sshSessionWorktree = worktree({
  worktreeId: 'ssh-session-wt',
  repoId: 'ssh-repo',
  path: '/home/ada/ssh-repo/feature'
})
const routeWorktree = worktree({ worktreeId: 'route-wt', path: '/Users/ada/repo/main' })

function folderWorktree(folderId: string, path: string): Worktree {
  return worktree({
    worktreeId: `folder:${folderId}`,
    repoId: 'folder-workspace:group-local',
    workspaceKind: 'folder-workspace',
    path
  })
}

function resolve(
  sessionOverrides: Partial<AiVaultSession>,
  active: Worktree,
  others: Partial<ResumeArgs> = {}
) {
  return resolveMobileAiVaultSessionResumeTarget({
    session: session(sessionOverrides),
    activeWorktreeId: active.worktreeId,
    worktrees: [active],
    repos,
    ...others
  })
}

const folders = { folderWorkspaces, projectGroups }
const inSshWorktree = (overrides: Partial<AiVaultSession>) =>
  resolve({ cwd: SSH_CWD, ...overrides }, sshSessionWorktree)

const readyOnRoute = {
  status: 'ready',
  worktreeId: 'route-wt',
  targetStatus: 'local',
  workspacePath: '/Users/ada/repo/main',
  terminalPlatform: null
}
const blockedWith = (text: string) => ({
  status: 'blocked',
  message: expect.stringContaining(text)
})
const OPEN_LOCAL = {
  status: 'blocked',
  message: 'Open a local workspace before resuming a session.'
}

describe('mobile AI Vault resume target guards', () => {
  it('resumes a WSL-stored session in an SSH workspace into that distro (#26818)', () => {
    expect(inSshWorktree({ filePath: WSL_TRANSCRIPT })).toEqual({
      status: 'ready',
      worktreeId: 'ssh-session-wt',
      targetStatus: 'ssh',
      workspacePath: '/home/ada/ssh-repo/feature',
      terminalPlatform: null
    })
  })

  it('resumes a session scanned on the same SSH host in that host workspace', () => {
    const target = inSshWorktree({ executionHostId: 'ssh:builder', filePath: REMOTE_TRANSCRIPT })
    expect(target).toMatchObject({ status: 'ready', targetStatus: 'ssh' })
  })

  it('blocks a session scanned on another SSH host', () => {
    const target = inSshWorktree({ executionHostId: 'ssh:other', filePath: REMOTE_TRANSCRIPT })
    expect(target.status).toBe('blocked')
  })

  it('blocks a WSL Antigravity IDE transcript in an SSH workspace', () => {
    const target = inSshWorktree({
      agent: 'antigravity',
      filePath:
        '//wsl.localhost/Ubuntu/home/ada/.gemini/antigravity-ide/brain/id/transcript_full.jsonl'
    })
    expect(target.status).toBe('blocked')
  })

  it('resumes a WSL-stored session in an SSH folder workspace', () => {
    const target = resolve(
      { cwd: '/home/ada/folder/src', filePath: WSL_TRANSCRIPT },
      folderWorktree('folder-ssh', '/home/ada/folder'),
      folders
    )
    expect(target).toMatchObject({ status: 'ready', targetStatus: 'ssh' })
  })

  it('resolves project-scope rows to the matched session worktree before the route worktree', () => {
    const target = resolve({ cwd: '/Users/ada/repo/feature/src' }, routeWorktree, {
      worktrees: [
        routeWorktree,
        worktree({ worktreeId: 'session-wt', path: '/Users/ada/repo/feature' })
      ]
    })
    expect(target).toEqual({
      ...readyOnRoute,
      worktreeId: 'session-wt',
      workspacePath: '/Users/ada/repo/feature'
    })
  })

  it('falls back to the active route worktree when the session worktree is archived', () => {
    const archived = worktree({
      worktreeId: 'archived-wt',
      path: '/Users/ada/repo/archive',
      isArchived: true
    })
    const target = resolve({ cwd: '/Users/ada/repo/archive/src' }, routeWorktree, {
      worktrees: [routeWorktree, archived]
    })
    expect(target).toEqual(readyOnRoute)
  })

  it('blocks runtime targets when no supported fallback is available', () => {
    const target = resolve(
      { cwd: '/Users/ada/runtime/app' },
      worktree({ worktreeId: 'runtime-wt', repoId: 'runtime-repo', path: '/Users/ada/runtime' })
    )
    expect(target).toMatchObject(blockedWith('runtime-hosted'))
  })

  it('blocks SSH folder workspace targets for a host-local transcript', () => {
    const target = resolve(
      { cwd: '/home/ada/folder/src' },
      folderWorktree('folder-ssh', '/home/ada/folder'),
      folders
    )
    expect(target).toMatchObject(blockedWith('different host'))
  })

  it('skips an SSH session-worktree candidate in favor of a local active-worktree fallback', () => {
    const target = resolve({ cwd: SSH_CWD }, routeWorktree, {
      worktrees: [routeWorktree, sshSessionWorktree]
    })
    expect(target).toEqual(readyOnRoute)
  })

  it('blocks SSH session worktrees with the SSH message when no local fallback exists', () => {
    expect(inSshWorktree({})).toMatchObject(blockedWith('different host'))
  })

  it('blocks folder workspaces whose candidate repos include a runtime owner', () => {
    const runtimeInFolder = {
      id: 'runtime-in-folder',
      path: '/workspace/folder/repo',
      connectionId: null,
      executionHostId: 'runtime:devbox' as const
    }
    const target = resolve(
      { cwd: '/workspace/folder/src' },
      folderWorktree('folder-runtime-candidate', '/workspace/folder'),
      {
        repos: [...repos, runtimeInFolder],
        folderWorkspaces: [
          {
            id: 'folder-runtime-candidate',
            projectGroupId: 'group-local',
            folderPath: '/workspace/folder'
          }
        ],
        projectGroups
      }
    )
    expect(target).toMatchObject(blockedWith('runtime-hosted'))
  })

  it('blocks folder workspaces when folder metadata is unavailable', () => {
    const target = resolve(
      { cwd: '/Users/ada/folder/src' },
      folderWorktree('missing-folder', '/Users/ada/folder'),
      { folderWorkspaces: [], projectGroups }
    )
    expect(target).toEqual(OPEN_LOCAL)
  })

  it('blocks folder workspaces with mixed candidate repo hosts as unknown', () => {
    const target = resolve(
      { cwd: '/Users/ada/mixed/src' },
      folderWorktree('folder-mixed', '/Users/ada/mixed'),
      {
        repos: [
          { id: 'local-in-folder', path: '/Users/ada/mixed/local', connectionId: null },
          { id: 'ssh-in-folder', path: '/Users/ada/mixed/ssh', connectionId: 'builder' }
        ],
        folderWorkspaces: [
          { id: 'folder-mixed', projectGroupId: 'group-local', folderPath: '/Users/ada/mixed' }
        ],
        projectGroups
      }
    )
    expect(target).toEqual(OPEN_LOCAL)
  })
})
