import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import {
  getAiVaultAgentProviderSession,
  buildAiVaultResumeCopyCommandForWorktree,
  buildAiVaultResumeStartupForWorktree
} from './ai-vault-resume-command'
import { dropDeletedRemoteResumeCwd } from './ai-vault-session-resume-preparation'

vi.mock('@/lib/new-workspace', () => ({
  CLIENT_PLATFORM: 'darwin'
}))

afterEach(() => {
  vi.unstubAllGlobals()
})

type AiVaultResumeCommandState = Pick<
  AppState,
  | 'activeRepoId'
  | 'activeWorktreeId'
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'projects'
  | 'repos'
  | 'settings'
  | 'worktreesByRepo'
>

function makeState(args: { worktreePath: string }): AiVaultResumeCommandState {
  return {
    activeRepoId: 'repo-1',
    activeWorktreeId: 'repo-1::worktree-1',
    folderWorkspaces: [],
    projectGroups: [],
    repos: [{ id: 'repo-1', path: '/Users/alice/repo' }],
    projects: [
      {
        id: 'repo-1',
        sourceRepoIds: ['repo-1']
      }
    ],
    settings: {
      agentDefaultArgs: { claude: '', codex: '' },
      agentDefaultEnv: { claude: {}, codex: {} }
    },
    worktreesByRepo: {
      'repo-1': [
        {
          id: 'repo-1::worktree-1',
          repoId: 'repo-1',
          path: args.worktreePath
        }
      ]
    }
  } as unknown as AiVaultResumeCommandState
}

function buildQueuedAiVaultResumeCommand(
  args: Parameters<typeof buildAiVaultResumeStartupForWorktree>[0]
): string {
  return buildAiVaultResumeStartupForWorktree(args).command
}

describe('ai vault resume command runtime', () => {
  it.each(['local', 'ssh:reference-host'] as const)(
    'starts a fresh IDE reference on %s with model and environment preserved',
    (executionHostId) => {
      const state = makeState({
        worktreePath: '/home/example/project'
      })
      if (executionHostId !== 'local') {
        state.repos = state.repos.map((repo) => ({ ...repo, executionHostId }))
      }
      const session = {
        agent: 'antigravity' as const,
        sessionId: 'ide-id',
        cwd: '/home/example/project',
        codexHome: null,
        executionHostId,
        executionHostPlatform: 'linux' as const,
        resumeCommand: 'agy --conversation ide-id',
        filePath:
          executionHostId === 'local'
            ? '/Users/example/.gemini/antigravity-ide/brain/ide-id/.system_generated/logs/transcript_full.jsonl'
            : '/home/example/.gemini/antigravity-ide/brain/ide-id/.system_generated/logs/transcript_full.jsonl'
      }
      if (!state.settings) {
        throw new Error('Missing fixture settings')
      }
      state.settings.agentDefaultArgs = { antigravity: '--model claude-sonnet-4-6' }
      state.settings.agentDefaultEnv = { antigravity: { AGY_CLI_HIDE_ACCOUNT_INFO: '1' } }
      const startup = buildAiVaultResumeStartupForWorktree({ state, session })
      expect(startup.command).toContain('--prompt-interactive')
      expect(startup.command).not.toContain('--conversation')
      expect(startup.command).toContain('--model')
      expect(startup.command).toContain('claude-sonnet-4-6')
      expect(startup.env).toMatchObject({ AGY_CLI_HIDE_ACCOUNT_INFO: '1' })
      expect(startup.providerSession).toBeUndefined()
      expect(getAiVaultAgentProviderSession(session)).toBeNull()
      expect(startup.cwd).toBe('/home/example/project')
    }
  )

  it('queues a local resume in the session folder', () => {
    const state = makeState({
      worktreePath: '/Users/alice/repo'
    })

    expect(
      buildAiVaultResumeStartupForWorktree({
        state,
        worktreeId: 'repo-1::worktree-1',
        session: {
          agent: 'claude',
          sessionId: 'session one',
          cwd: '/Users/alice/repo',
          codexHome: null
        }
      })
    ).toMatchObject({
      command: "claude '--resume' 'session one'",
      cwd: '/Users/alice/repo'
    })
  })

  it('copies a real-home Codex command that clears inherited homes in POSIX shells', () => {
    const state = makeState({
      worktreePath: '/home/alice/repo'
    })

    expect(
      buildAiVaultResumeCopyCommandForWorktree({
        state,
        session: {
          agent: 'codex',
          sessionId: 'session one',
          cwd: '/home/alice/repo',
          codexHome: null
        }
      })
    ).toBe(
      `cd '/home/alice/repo' 2>/dev/null; env -u CODEX_HOME -u QUIRKY_CODEX_HOME codex '-c' 'tui.resume_cwd=current' 'resume' 'session one'`
    )
  })

  it('keeps copied custom-home Codex commands pinned to that home', () => {
    const state = makeState({
      worktreePath: '/home/alice/repo'
    })

    const command = buildAiVaultResumeCopyCommandForWorktree({
      state,
      session: {
        agent: 'codex',
        sessionId: 'session one',
        cwd: '/home/alice/repo',
        codexHome: '/home/alice/custom-codex'
      }
    })

    expect(command).toBe(
      "cd '/home/alice/repo' 2>/dev/null; CODEX_HOME='/home/alice/custom-codex' codex '-c' 'tui.resume_cwd=current' 'resume' 'session one'"
    )
    expect(command).not.toContain('unset CODEX_HOME')
  })

  it('uses configured agent defaults for resumable session history entries', () => {
    const state = makeState({
      worktreePath: '/Users/alice/repo'
    })
    state.settings = {
      ...state.settings,
      agentDefaultArgs: { claude: '--dangerously-skip-permissions --effort max' },
      agentDefaultEnv: { claude: { ANTHROPIC_BASE_URL: 'https://claude.example.test' } }
    } as never

    expect(
      buildAiVaultResumeStartupForWorktree({
        state,
        worktreeId: 'repo-1::worktree-1',
        session: {
          agent: 'claude',
          sessionId: 'session-1',
          cwd: '/home/alice/repo',
          codexHome: null
        }
      })
    ).toEqual({
      command: "claude '--dangerously-skip-permissions' '--effort' 'max' '--resume' 'session-1'",
      cwd: '/home/alice/repo',
      env: { ANTHROPIC_BASE_URL: 'https://claude.example.test' },
      launchConfig: {
        agentCommand: "claude '--dangerously-skip-permissions' '--effort' 'max'",
        agentArgs: '--dangerously-skip-permissions --effort max',
        agentEnv: { ANTHROPIC_BASE_URL: 'https://claude.example.test' }
      },
      providerSession: { key: 'session_id', id: 'session-1' }
    })
  })

  // Why: these agents resume by transcript path rather than session id (#24408).
  it.each(['omp', 'pi', 'prime-agent'] as const)('resumes %s by its transcript path', (agent) => {
    const state = makeState({ worktreePath: '/home/alice/repo' })
    const filePath = '/home/alice/.pi/agent/sessions/--home-alice-repo--/2026_sess.jsonl'
    const startup = buildAiVaultResumeStartupForWorktree({
      state,
      worktreeId: 'repo-1::worktree-1',
      session: {
        agent,
        sessionId: 'sess',
        filePath,
        cwd: '/home/alice/repo',
        codexHome: null
      }
    })

    expect(startup.command).toContain(filePath)
    if (agent !== 'omp') {
      expect(startup.providerSession).toMatchObject({ transcriptPath: filePath })
    }
  })

  it('deletes inherited Codex homes when resuming a real-home session', () => {
    const state = makeState({ worktreePath: '/home/alice/repo' })

    expect(
      buildAiVaultResumeStartupForWorktree({
        state,
        worktreeId: 'repo-1::worktree-1',
        session: {
          agent: 'codex',
          sessionId: 'session one',
          cwd: '/home/alice/repo',
          codexHome: null
        }
      })
    ).toMatchObject({
      command: "codex '-c' 'tui.resume_cwd=current' 'resume' 'session one'",
      cwd: '/home/alice/repo',
      envToDelete: ['CODEX_HOME', 'QUIRKY_CODEX_HOME']
    })
  })

  it('resumes an SSH session at the workspace root once the host reports its folder deleted', async () => {
    const pathExists = vi.fn().mockResolvedValue(false)
    vi.stubGlobal('window', { api: { fs: { pathExists } } })
    const session = {
      agent: 'codex' as const,
      sessionId: 'session one',
      cwd: '/home/alice/wt/feat-x',
      codexHome: '/home/alice/.codex',
      executionHostId: 'ssh:dev-box' as const,
      executionHostPlatform: 'linux' as const,
      resumeCommand:
        "cd '/home/alice/wt/feat-x' 2>/dev/null; CODEX_HOME='/home/alice/.codex' codex resume 'session one'"
    }

    const startup = buildAiVaultResumeStartupForWorktree({
      state: makeState({ worktreePath: '/home/alice/wt/main' }),
      worktreeId: 'repo-1::worktree-1',
      session: await dropDeletedRemoteResumeCwd(session)
    })

    // Why: typing `cd <deleted folder> && …` into the SSH shell stopped the agent, and Codex
    // resumed at the root would still prompt with the deleted folder preselected (#17745).
    expect(startup.command).not.toContain('feat-x')
    expect(startup.command).toContain("'-c' 'tui.resume_cwd=current' 'resume'")
    expect(startup.cwd).toBeUndefined()
    expect(pathExists).toHaveBeenCalledWith({
      filePath: '/home/alice/wt/feat-x',
      connectionId: 'dev-box'
    })
  })

  it('rebuilds remote real-home Codex commands without a stored home assignment', () => {
    const state = makeState({ worktreePath: '/home/alice/repo' })
    state.repos = [{ id: 'repo-1', path: '/home/alice/repo', connectionId: 'ssh-1' }] as never

    expect(
      buildAiVaultResumeStartupForWorktree({
        state,
        worktreeId: 'repo-1::worktree-1',
        session: {
          agent: 'codex',
          sessionId: 'session one',
          cwd: '/home/alice/repo',
          codexHome: null,
          executionHostId: 'ssh:dev-box',
          resumeCommand: "CODEX_HOME='/root/.codex' codex resume 'session one'"
        }
      })
    ).toMatchObject({
      command: "codex '-c' 'tui.resume_cwd=current' 'resume' 'session one'",
      cwd: '/home/alice/repo',
      envToDelete: ['CODEX_HOME', 'QUIRKY_CODEX_HOME'],
      providerSession: { key: 'session_id', id: 'session one' }
    })
  })

  it('rebuilds remote real-home Codex commands when the override is blank', () => {
    const state = makeState({ worktreePath: '/home/alice/repo' })
    state.repos = [{ id: 'repo-1', path: '/home/alice/repo', connectionId: 'ssh-1' }] as never

    expect(
      buildQueuedAiVaultResumeCommand({
        state,
        worktreeId: 'repo-1::worktree-1',
        commandOverride: '   ',
        session: {
          agent: 'codex',
          sessionId: 'session one',
          cwd: '/home/alice/repo',
          codexHome: null,
          executionHostId: 'ssh:dev-box',
          resumeCommand: "CODEX_HOME='/root/.codex' codex resume 'session one'"
        }
      })
    ).toBe("codex '-c' 'tui.resume_cwd=current' 'resume' 'session one'")
  })

  it('copies remote real-home Codex commands with explicit environment cleanup', () => {
    const state = makeState({ worktreePath: '/home/alice/repo' })
    state.repos = [{ id: 'repo-1', path: '/home/alice/repo', connectionId: 'ssh-1' }] as never

    const command = buildAiVaultResumeCopyCommandForWorktree({
      state,
      worktreeId: 'repo-1::worktree-1',
      session: {
        agent: 'codex',
        sessionId: 'session one',
        cwd: '/home/alice/repo',
        codexHome: null,
        executionHostId: 'runtime:env-1',
        executionHostPlatform: 'linux',
        resumeCommand: "CODEX_HOME='/retired/shared-home' codex resume 'session one'"
      }
    })

    expect(command).toBe(
      `cd '/home/alice/repo' 2>/dev/null; env -u CODEX_HOME -u QUIRKY_CODEX_HOME codex '-c' 'tui.resume_cwd=current' 'resume' 'session one'`
    )
    expect(command).not.toContain('/retired/shared-home')
  })

  it('rebuilds the command when a non-blank override is supplied for a remote session', () => {
    const state = makeState({ worktreePath: '/home/alice/repo' })
    state.repos = [{ id: 'repo-1', path: '/home/alice/repo', connectionId: 'ssh-1' }] as never

    expect(
      buildQueuedAiVaultResumeCommand({
        state,
        worktreeId: 'repo-1::worktree-1',
        commandOverride: 'my-codex',
        session: {
          agent: 'codex',
          sessionId: 'session one',
          cwd: '/home/alice/repo',
          codexHome: null,
          executionHostId: 'ssh:dev-box',
          resumeCommand: "CODEX_HOME='/root/.codex' codex resume 'session one'"
        }
      })
    ).toBe("my-codex '-c' 'tui.resume_cwd=current' 'resume' 'session one'")
  })

  it('rebuilds overridden remote commands with the recorded remote host platform', () => {
    const state = makeState({
      worktreePath: '/home/alice/repo'
    })
    state.repos = [{ id: 'repo-1', path: '/home/alice/repo', connectionId: 'ssh-1' }] as never

    expect(
      buildQueuedAiVaultResumeCommand({
        state,
        worktreeId: 'repo-1::worktree-1',
        commandOverride: 'my-codex',
        session: {
          agent: 'codex',
          sessionId: 'session one',
          cwd: '/home/alice/repo',
          codexHome: '/home/alice/.codex',
          executionHostId: 'ssh:dev-box',
          executionHostPlatform: 'linux',
          resumeCommand: "CODEX_HOME='/home/alice/.codex' codex resume 'session one'"
        }
      })
    ).toBe(
      "CODEX_HOME='/home/alice/.codex' my-codex '-c' 'tui.resume_cwd=current' 'resume' 'session one'"
    )
  })

  it('applies the user default args to local Copilot AI Vault resumes', () => {
    const state = makeState({ worktreePath: '/home/alice/repo' })
    state.settings = { ...state.settings, agentDefaultArgs: { copilot: '--yolo' } } as never

    expect(
      buildQueuedAiVaultResumeCommand({
        state,
        worktreeId: 'repo-1::worktree-1',
        session: {
          agent: 'copilot',
          sessionId: '940237d9-c712-48e8-bca1-fd75fc4a8d4b',
          cwd: '/home/alice/repo',
          codexHome: null
        }
      })
    ).toBe("copilot '--yolo' '--resume=940237d9-c712-48e8-bca1-fd75fc4a8d4b'")
  })

  it('keeps the scanner resume command for remote Copilot sessions', () => {
    const state = makeState({ worktreePath: '/home/alice/repo' })
    state.repos = [{ id: 'repo-1', path: '/home/alice/repo', connectionId: 'ssh-1' }] as never

    expect(
      buildQueuedAiVaultResumeCommand({
        state,
        worktreeId: 'repo-1::worktree-1',
        session: {
          agent: 'copilot',
          sessionId: '940237d9-c712-48e8-bca1-fd75fc4a8d4b',
          cwd: '/home/alice/repo',
          codexHome: null,
          executionHostId: 'ssh:dev-box',
          resumeCommand: "copilot --resume='940237d9-c712-48e8-bca1-fd75fc4a8d4b'"
        }
      })
    ).toBe("copilot --resume='940237d9-c712-48e8-bca1-fd75fc4a8d4b'")
  })

  it('ignores a stored resume command for local-host sessions', () => {
    const state = makeState({ worktreePath: '/home/alice/repo' })
    state.repos = [{ id: 'repo-1', path: '/home/alice/repo', connectionId: 'ssh-1' }] as never

    expect(
      buildQueuedAiVaultResumeCommand({
        state,
        worktreeId: 'repo-1::worktree-1',
        session: {
          agent: 'codex',
          sessionId: 'session one',
          cwd: '/home/alice/repo',
          codexHome: null,
          executionHostId: 'local',
          resumeCommand: "CODEX_HOME='/root/.codex' codex resume 'session one'"
        }
      })
    ).toBe("codex '-c' 'tui.resume_cwd=current' 'resume' 'session one'")
  })
})
