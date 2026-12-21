import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type * as GitStatusModule from '../git/status'
import type * as CommitMessageTextGenerationModule from '../text-generation/commit-message-text-generation'
import type * as PullRequestContextModule from '../text-generation/pull-request-context'
import {
  SSH_HOST_NOT_SERVED_MESSAGE,
  SshHostNotServedError
} from '../providers/ssh-host-not-served-error'
import { RuntimeGitCommands } from './quirky-runtime-git'
import type { ResolvedRuntimeGitWorktree } from './runtime-git-command-target'

const mocks = vi.hoisted(() => ({
  checkoutBranch: vi.fn(),
  discardChanges: vi.fn(),
  listLocalBranches: vi.fn(),
  getStagedCommitContext: vi.fn(),
  getPullRequestDraftContext: vi.fn(),
  generateCommitMessageFromContext: vi.fn(),
  generatePullRequestFieldsFromContext: vi.fn(),
  resolveCommitMessageSettings: vi.fn(),
  resolveHostedReviewBodyForGeneration: vi.fn(),
  loadPullRequestLinkedIssue: vi.fn(),
  getStatus: vi.fn(),
  cancelGenerateCommitMessageLocal: vi.fn(),
  cancelGeneratePullRequestFieldsLocal: vi.fn(),
  discoverCommitMessageModelsLocal: vi.fn()
}))

vi.mock('../git/status', async () => ({
  ...(await vi.importActual<typeof GitStatusModule>('../git/status')),
  discardChanges: mocks.discardChanges,
  getStagedCommitContext: mocks.getStagedCommitContext,
  getStatus: mocks.getStatus
}))

vi.mock('../git/checkout', () => ({
  checkoutBranch: mocks.checkoutBranch,
  listLocalBranches: mocks.listLocalBranches
}))

vi.mock('../text-generation/commit-message-text-generation', async () => ({
  ...(await vi.importActual<typeof CommitMessageTextGenerationModule>(
    '../text-generation/commit-message-text-generation'
  )),
  generateCommitMessageFromContext: mocks.generateCommitMessageFromContext,
  generatePullRequestFieldsFromContext: mocks.generatePullRequestFieldsFromContext,
  resolveCommitMessageSettings: mocks.resolveCommitMessageSettings,
  cancelGenerateCommitMessageLocal: mocks.cancelGenerateCommitMessageLocal,
  cancelGeneratePullRequestFieldsLocal: mocks.cancelGeneratePullRequestFieldsLocal,
  discoverCommitMessageModelsLocal: mocks.discoverCommitMessageModelsLocal
}))

vi.mock('../text-generation/pull-request-context', async () => ({
  ...(await vi.importActual<typeof PullRequestContextModule>(
    '../text-generation/pull-request-context'
  )),
  getPullRequestDraftContext: mocks.getPullRequestDraftContext
}))

vi.mock('../source-control/pull-request-template', () => ({
  resolveHostedReviewBodyForGeneration: mocks.resolveHostedReviewBodyForGeneration
}))

vi.mock('../source-control/pull-request-linked-issue', () => ({
  loadPullRequestLinkedIssue: mocks.loadPullRequestLinkedIssue
}))

const tempDirs: string[] = []

function makeWorktree(path: string, linkedIssue: number | null = null): ResolvedRuntimeGitWorktree {
  // Why: `satisfies Partial<…>` keeps every field name and type checked against the
  // real worktree shape (the widening cast alone would let these tests keep passing
  // against a `linkedIssue` key production no longer has) while still allowing the
  // fixture to omit the fields these tests never read.
  const worktree = {
    id: 'wt-1',
    repoId: 'repo-1',
    path,
    linkedIssue,
    git: {
      path,
      branch: 'main',
      isBare: false,
      isMainWorktree: false,
      head: 'a'.repeat(40)
    }
  } satisfies Partial<ResolvedRuntimeGitWorktree>
  return worktree as unknown as ResolvedRuntimeGitWorktree
}

function localTarget(worktreePath: string, linkedIssue: number | null = null) {
  return { worktree: makeWorktree(worktreePath, linkedIssue), executionHostId: 'local' as const }
}

function makeCommands(worktreePath: string): RuntimeGitCommands {
  return new RuntimeGitCommands({
    resolveRuntimeGitTarget: async () => localTarget(worktreePath),
    getRuntimeSettings: () => ({}) as GlobalSettings
  })
}

describe('RuntimeGitCommands', () => {
  beforeEach(() => {
    mocks.getStagedCommitContext.mockReset()
    mocks.getPullRequestDraftContext.mockReset()
    mocks.generateCommitMessageFromContext.mockReset()
    mocks.generatePullRequestFieldsFromContext.mockReset()
    mocks.resolveCommitMessageSettings.mockReset()
    mocks.resolveHostedReviewBodyForGeneration.mockReset()
    mocks.resolveHostedReviewBodyForGeneration.mockImplementation(async ({ body }) => body)
    mocks.loadPullRequestLinkedIssue.mockReset()
    mocks.loadPullRequestLinkedIssue.mockResolvedValue(null)
    mocks.getStatus.mockReset()
    mocks.checkoutBranch.mockReset()
    mocks.discardChanges.mockReset()
    mocks.listLocalBranches.mockReset()
    mocks.cancelGenerateCommitMessageLocal.mockReset()
    mocks.cancelGeneratePullRequestFieldsLocal.mockReset()
    mocks.discoverCommitMessageModelsLocal.mockReset()
  })

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  // Why: a directory-only ignore rule (`node_modules/`) never matches the shared
  // symlink, so Git reports it untracked forever. Runtime/CLI status has to tell
  // getStatus which untracked entries are Quirky's own (issue #10451); nothing else
  // asserts this call site supplies them.
  it('passes the repo shared link paths through local runtime status', async () => {
    mocks.getStatus.mockResolvedValue({ entries: [], conflictOperation: 'none' })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => ({
        executionHostId: 'local',
        worktree: makeWorktree('/workspace/feature'),
        repo: { path: '/workspace/repo', symlinkPaths: ['node_modules'] } as never
      }),
      getRuntimeSettings: () => ({}) as GlobalSettings
    })

    await commands.getRuntimeGitStatus('id:wt-1')

    expect(mocks.getStatus).toHaveBeenCalledWith('/workspace/feature', {
      admissionTier: 'status',
      sharedLinkPaths: ['node_modules']
    })
  })

  it('refuses an SSH runtime status without running git here', async () => {
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => ({
        worktree: makeWorktree('/remote/repo'),
        repo: { path: '/remote/repo', symlinkPaths: ['node_modules'] } as never,
        executionHostId: 'ssh:conn-1'
      }),
      getRuntimeSettings: () => ({}) as GlobalSettings
    })

    await expect(commands.getRuntimeGitStatus('id:wt-1')).rejects.toThrow(SshHostNotServedError)
    expect(mocks.getStatus).not.toHaveBeenCalled()
  })

  it('checks out a local branch through the resolved worktree', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => ({
        executionHostId: 'local',
        worktree: makeWorktree(worktreePath),
        localGitOptions: { wslDistro: 'Ubuntu' }
      }),
      getRuntimeSettings: () => ({}) as GlobalSettings
    })
    mocks.checkoutBranch.mockResolvedValue(undefined)

    await expect(commands.checkoutRuntimeGitBranch('id:wt-1', 'feature/x')).resolves.toEqual({
      ok: true,
      branch: 'feature/x'
    })

    expect(mocks.checkoutBranch).toHaveBeenCalledWith(worktreePath, 'feature/x', {
      admissionTier: 'interactive',
      wslDistro: 'Ubuntu'
    })
  })

  it('lists local branches through the resolved worktree', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const commands = makeCommands(worktreePath)
    mocks.listLocalBranches.mockResolvedValue({ current: 'main', branches: ['main', 'feature/x'] })

    await expect(commands.listRuntimeGitLocalBranches('id:wt-1')).resolves.toEqual({
      current: 'main',
      branches: ['main', 'feature/x']
    })

    expect(mocks.listLocalBranches).toHaveBeenCalledWith(worktreePath, {})
  })

  it('prioritizes a local single-file discard without losing WSL routing', async () => {
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => ({
        executionHostId: 'local',
        worktree: makeWorktree('/workspace/repo'),
        localGitOptions: { wslDistro: 'Ubuntu' }
      }),
      getRuntimeSettings: () => ({}) as GlobalSettings
    })

    await commands.discardRuntimeGitPath('id:wt-1', 'src/app.ts')

    expect(mocks.discardChanges).toHaveBeenCalledWith('/workspace/repo', 'src/app.ts', {
      admissionTier: 'interactive',
      wslDistro: 'Ubuntu'
    })
  })

  it('rejects slash-only git mutation paths before they can target the worktree root', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const commands = makeCommands(worktreePath)

    await expect(commands.bulkDiscardRuntimeGitPaths('id:wt-1', ['///'])).rejects.toThrow(
      'invalid_relative_path'
    )
    await expect(commands.discardRuntimeGitPath('id:wt-1', '///')).rejects.toThrow(
      'invalid_relative_path'
    )
  })

  it('prepares the selected local agent environment before generating commit messages', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = {
      branch: 'main',
      stagedSummary: 'M\tREADME.md',
      stagedPatch: '+hello'
    }
    const params = { agentId: 'codex', model: 'gpt-5.4-mini', thinkingLevel: 'low' }
    mocks.resolveCommitMessageSettings.mockReturnValue({ ok: true, params })
    mocks.getStagedCommitContext.mockResolvedValue(context)
    mocks.generateCommitMessageFromContext.mockResolvedValue({
      success: true,
      message: 'docs: update readme'
    })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget(worktreePath),
      getRuntimeSettings: () =>
        ({
          commitMessageAi: { enabled: true, agentId: 'codex' },
          agentCmdOverrides: {}
        }) as GlobalSettings,
      getCommitMessageAgentEnvironment: () => ({
        prepareForCodexLaunch: () => '/managed/codex-home'
      })
    })

    await expect(commands.generateRuntimeCommitMessage('id:wt-1')).resolves.toEqual({
      success: true,
      message: 'docs: update readme'
    })

    expect(mocks.resolveCommitMessageSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        commitMessageAi: { enabled: true, agentId: 'codex' }
      }),
      'local',
      'commitMessage',
      null
    )
    expect(mocks.generateCommitMessageFromContext).toHaveBeenCalledWith(
      context,
      params,
      expect.objectContaining({
        kind: 'local',
        cwd: worktreePath,
        env: expect.objectContaining({ CODEX_HOME: '/managed/codex-home' })
      })
    )
  })

  it('routes local WSL project runtime commit-message generation through the runtime target', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = {
      branch: 'main',
      stagedSummary: 'M\tREADME.md',
      stagedPatch: '+hello'
    }
    const params = { agentId: 'codex', model: 'gpt-5.4-mini', thinkingLevel: 'low' }
    const prepareForCodexLaunch = vi.fn(() => '\\\\wsl.localhost\\Ubuntu\\home\\tester\\.codex')
    mocks.resolveCommitMessageSettings.mockReturnValue({ ok: true, params })
    mocks.getStagedCommitContext.mockResolvedValue(context)
    mocks.generateCommitMessageFromContext.mockResolvedValue({
      success: true,
      message: 'docs: update readme'
    })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => ({
        executionHostId: 'local',
        worktree: makeWorktree(worktreePath),
        localGitOptions: { wslDistro: 'Ubuntu' }
      }),
      getRuntimeSettings: () =>
        ({
          commitMessageAi: { enabled: true, agentId: 'codex' },
          agentCmdOverrides: {}
        }) as GlobalSettings,
      getCommitMessageAgentEnvironment: () => ({
        prepareForCodexLaunch
      })
    })

    await expect(commands.generateRuntimeCommitMessage('id:wt-1')).resolves.toEqual({
      success: true,
      message: 'docs: update readme'
    })

    expect(mocks.getStagedCommitContext).toHaveBeenCalledWith(worktreePath, {
      admissionTier: 'interactive',
      wslDistro: 'Ubuntu'
    })
    expect(prepareForCodexLaunch).toHaveBeenCalledWith({
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })
    expect(mocks.generateCommitMessageFromContext).toHaveBeenCalledWith(
      context,
      params,
      expect.objectContaining({
        kind: 'local',
        cwd: worktreePath,
        wslDistro: 'Ubuntu',
        env: expect.objectContaining({ CODEX_HOME: '/home/tester/.codex' })
      })
    )
  })

  it('uses one-shot resolved params before runtime commit-message defaults', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = {
      branch: 'main',
      stagedSummary: 'M\tREADME.md',
      stagedPatch: '+hello'
    }
    const sourceControlAiResolvedParams = {
      agentId: 'codex' as const,
      model: 'gpt-5.5',
      thinkingLevel: 'high',
      customPrompt: 'Use Conventional Commits.'
    }
    mocks.getStagedCommitContext.mockResolvedValue(context)
    mocks.generateCommitMessageFromContext.mockResolvedValue({
      success: true,
      message: 'feat: update readme'
    })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget(worktreePath),
      getRuntimeSettings: () =>
        ({
          sourceControlAi: {
            commitMessage: {
              enabled: true,
              agentId: 'cursor',
              customPrompt: 'Saved default that should not win.'
            }
          }
        }) as unknown as GlobalSettings
    })

    await expect(
      commands.generateRuntimeCommitMessage('id:wt-1', { sourceControlAiResolvedParams })
    ).resolves.toEqual({
      success: true,
      message: 'feat: update readme'
    })

    expect(mocks.resolveCommitMessageSettings).not.toHaveBeenCalled()
    expect(mocks.generateCommitMessageFromContext).toHaveBeenCalledWith(
      context,
      sourceControlAiResolvedParams,
      expect.objectContaining({
        kind: 'local',
        cwd: worktreePath
      })
    )
  })

  it('uses one-shot resolved params before runtime pull-request defaults', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = {
      base: 'main',
      branch: 'feature/source-control-ai',
      commitSummary: 'abc123 feat: test',
      changeSummary: 'M README.md',
      patch: '+hello',
      currentTitle: '',
      currentBody: '',
      currentDraft: false
    }
    const sourceControlAiResolvedParams = {
      agentId: 'codex' as const,
      model: 'gpt-5.5',
      thinkingLevel: 'high',
      commandInputTemplate: '{basePrompt}\n\nUse release-note style.'
    }
    mocks.getPullRequestDraftContext.mockResolvedValue(context)
    mocks.generatePullRequestFieldsFromContext.mockResolvedValue({
      success: true,
      fields: {
        base: 'main',
        title: 'Improve Source Control AI',
        body: 'Body',
        draft: false
      }
    })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget(worktreePath),
      getRuntimeSettings: () =>
        ({
          sourceControlAi: {
            pullRequest: {
              enabled: true,
              agentId: 'cursor',
              customPrompt: 'Saved default that should not win.'
            }
          }
        }) as unknown as GlobalSettings
    })

    await expect(
      commands.generateRuntimePullRequestFields(
        'id:wt-1',
        { base: 'main', title: '', body: '', draft: false },
        { sourceControlAiResolvedParams }
      )
    ).resolves.toEqual({
      success: true,
      fields: {
        base: 'main',
        title: 'Improve Source Control AI',
        body: 'Body',
        draft: false
      }
    })

    expect(mocks.resolveCommitMessageSettings).not.toHaveBeenCalled()
    expect(mocks.generatePullRequestFieldsFromContext).toHaveBeenCalledWith(
      context,
      sourceControlAiResolvedParams,
      expect.objectContaining({
        kind: 'local',
        cwd: worktreePath
      })
    )
  })

  it('loads the hosted review template before generating pull-request fields', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const templateBody = '## Summary\n\n## Testing\n\n- [ ] Required checks'
    const context = {
      base: 'main',
      branch: 'feature/template-aware-pr',
      branchChangedByPreparation: false,
      commitSummary: 'abc123 feat: test',
      changeSummary: 'M README.md',
      patch: '+hello',
      currentTitle: '',
      currentBody: templateBody,
      currentDraft: false
    }
    const sourceControlAiResolvedParams = {
      agentId: 'codex' as const,
      model: 'gpt-5.5'
    }
    mocks.resolveHostedReviewBodyForGeneration.mockResolvedValue(templateBody)
    mocks.getPullRequestDraftContext.mockResolvedValue(context)
    mocks.generatePullRequestFieldsFromContext.mockResolvedValue({
      success: true,
      fields: {
        base: 'main',
        title: 'Use existing template',
        body: templateBody,
        draft: false
      }
    })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget(worktreePath),
      getRuntimeSettings: () => ({}) as GlobalSettings
    })

    await commands.generateRuntimePullRequestFields(
      'id:wt-1',
      {
        base: 'main',
        title: '',
        body: '',
        draft: false,
        provider: 'gitlab',
        useTemplate: true
      },
      { sourceControlAiResolvedParams }
    )

    expect(mocks.resolveHostedReviewBodyForGeneration).toHaveBeenCalledWith({
      body: '',
      repoPath: worktreePath,
      connectionId: undefined,
      provider: 'gitlab',
      useTemplate: true
    })
    expect(mocks.getPullRequestDraftContext).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        currentBody: templateBody
      })
    )
  })

  it('resolves SSH commit-message settings against the host cache, then reports it unserved', async () => {
    const worktreePath = '/remote/repo'
    const params = { agentId: 'cursor', model: 'remote-model' }
    mocks.resolveCommitMessageSettings.mockReturnValue({ ok: true, params })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => ({
        worktree: makeWorktree(worktreePath),
        executionHostId: 'ssh:conn-1'
      }),
      getRuntimeSettings: () =>
        ({
          commitMessageAi: {
            enabled: true,
            agentId: 'cursor',
            selectedModelByAgentByHost: { 'ssh:conn-1': { cursor: 'remote-model' } }
          }
        }) as unknown as GlobalSettings
    })

    await expect(commands.generateRuntimeCommitMessage('id:wt-1')).resolves.toEqual({
      success: false,
      error: SSH_HOST_NOT_SERVED_MESSAGE
    })

    expect(mocks.resolveCommitMessageSettings).toHaveBeenCalledWith(
      expect.any(Object),
      'ssh:conn-1',
      'commitMessage',
      null
    )
    expect(mocks.getStagedCommitContext).not.toHaveBeenCalled()
    expect(mocks.generateCommitMessageFromContext).not.toHaveBeenCalled()
  })

  it('enriches the local commit context with the workspace linked issue', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = { branch: 'main', stagedSummary: 'M\tREADME.md', stagedPatch: '+hello' }
    const params = { agentId: 'codex', model: 'gpt-5.4-mini' }
    mocks.resolveCommitMessageSettings.mockReturnValue({ ok: true, params })
    mocks.getStagedCommitContext.mockResolvedValue(context)
    mocks.generateCommitMessageFromContext.mockResolvedValue({ success: true, message: 'docs' })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget(worktreePath, 123),
      getRuntimeSettings: () => ({}) as GlobalSettings
    })

    await commands.generateRuntimeCommitMessage('id:wt-1')

    expect(mocks.generateCommitMessageFromContext).toHaveBeenCalledWith(
      { ...context, linkedIssue: 123 },
      params,
      expect.objectContaining({ kind: 'local' })
    )
  })

  it('prefers live meta over the linked issue projected onto the resolved worktree', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = { branch: 'main', stagedSummary: 'M\tREADME.md', stagedPatch: '+hello' }
    const params = { agentId: 'codex', model: 'gpt-5.4-mini' }
    mocks.resolveCommitMessageSettings.mockReturnValue({ ok: true, params })
    mocks.getStagedCommitContext.mockResolvedValue(context)
    mocks.generateCommitMessageFromContext.mockResolvedValue({ success: true, message: 'docs' })
    const getWorktreeLinkedIssue = vi.fn(() => 321)
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget(worktreePath, 123),
      getRuntimeSettings: () => ({}) as GlobalSettings,
      getWorktreeLinkedIssue
    })

    await commands.generateRuntimeCommitMessage('id:wt-1')

    expect(getWorktreeLinkedIssue).toHaveBeenCalledWith('wt-1')
    expect(mocks.generateCommitMessageFromContext).toHaveBeenCalledWith(
      { ...context, linkedIssue: 321 },
      params,
      expect.objectContaining({ kind: 'local' })
    )
  })

  it('drops a stale worktree issue number when live meta reports the workspace unlinked', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = { branch: 'main', stagedSummary: 'M\tREADME.md', stagedPatch: '+hello' }
    mocks.resolveCommitMessageSettings.mockReturnValue({
      ok: true,
      params: { agentId: 'codex', model: 'gpt-5.4-mini' }
    })
    mocks.getStagedCommitContext.mockResolvedValue(context)
    mocks.generateCommitMessageFromContext.mockResolvedValue({ success: true, message: 'docs' })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget(worktreePath, 123),
      getRuntimeSettings: () => ({}) as GlobalSettings,
      getWorktreeLinkedIssue: () => null
    })

    await commands.generateRuntimeCommitMessage('id:wt-1')

    expect(mocks.generateCommitMessageFromContext.mock.calls[0][0]).not.toHaveProperty(
      'linkedIssue'
    )
  })

  it('keeps the cached issue number when live meta is unavailable rather than unlinked', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = { branch: 'main', stagedSummary: 'M\tREADME.md', stagedPatch: '+hello' }
    const params = { agentId: 'codex', model: 'gpt-5.4-mini' }
    mocks.resolveCommitMessageSettings.mockReturnValue({ ok: true, params })
    mocks.getStagedCommitContext.mockResolvedValue(context)
    mocks.generateCommitMessageFromContext.mockResolvedValue({ success: true, message: 'docs' })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget(worktreePath, 123),
      getRuntimeSettings: () => ({}) as GlobalSettings,
      // Why: what the host reports when its store is not initialized yet.
      getWorktreeLinkedIssue: () => undefined
    })

    await commands.generateRuntimeCommitMessage('id:wt-1')

    expect(mocks.generateCommitMessageFromContext).toHaveBeenCalledWith(
      { ...context, linkedIssue: 123 },
      params,
      expect.objectContaining({ kind: 'local' })
    )
  })

  it('reads pull-request linked issues from live meta too', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = {
      base: 'main',
      branch: 'feature/login',
      commitSummary: 'abc123 feat: test',
      changeSummary: 'M README.md',
      patch: '+hello',
      currentTitle: '',
      currentBody: '',
      currentDraft: false
    }
    mocks.getPullRequestDraftContext.mockResolvedValue(context)
    mocks.generatePullRequestFieldsFromContext.mockResolvedValue({ success: true, fields: {} })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget(worktreePath, 123),
      getRuntimeSettings: () => ({}) as GlobalSettings,
      getWorktreeLinkedIssue: () => 321
    })

    await commands.generateRuntimePullRequestFields(
      'id:wt-1',
      { base: 'main', title: '', body: '', draft: false },
      { sourceControlAiResolvedParams: { agentId: 'codex' as const, model: 'gpt-5.5' } }
    )

    expect(mocks.generatePullRequestFieldsFromContext.mock.calls[0][0]).toEqual({
      ...context,
      linkedIssue: 321
    })
  })

  it('leaves the commit context untouched when no issue is linked', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = { branch: 'main', stagedSummary: 'M\tREADME.md', stagedPatch: '+hello' }
    const params = { agentId: 'codex', model: 'gpt-5.4-mini' }
    mocks.resolveCommitMessageSettings.mockReturnValue({ ok: true, params })
    mocks.getStagedCommitContext.mockResolvedValue(context)
    mocks.generateCommitMessageFromContext.mockResolvedValue({ success: true, message: 'docs' })

    await makeCommands(worktreePath).generateRuntimeCommitMessage('id:wt-1')

    expect(mocks.generateCommitMessageFromContext.mock.calls[0][0]).not.toHaveProperty(
      'linkedIssue'
    )
  })

  it('leaves the pull-request context untouched when no issue is linked', async () => {
    const worktreePath = mkdtempSync(join(tmpdir(), 'quirky-runtime-git-'))
    tempDirs.push(worktreePath)
    const context = {
      base: 'main',
      branch: 'feature/login',
      commitSummary: 'abc123 feat: test',
      changeSummary: 'M README.md',
      patch: '+hello',
      currentTitle: '',
      currentBody: '',
      currentDraft: false
    }
    const params = { agentId: 'codex' as const, model: 'gpt-5.5' }
    mocks.getPullRequestDraftContext.mockResolvedValue(context)
    mocks.generatePullRequestFieldsFromContext.mockResolvedValue({ success: true, fields: {} })

    await makeCommands(worktreePath).generateRuntimePullRequestFields(
      'id:wt-1',
      { base: 'main', title: '', body: '', draft: false },
      { sourceControlAiResolvedParams: params }
    )

    expect(mocks.generatePullRequestFieldsFromContext.mock.calls).toHaveLength(1)
    expect(mocks.generatePullRequestFieldsFromContext.mock.calls[0][0]).not.toHaveProperty(
      'linkedIssue'
    )
  })

  const inside = 'src/file.ts'
  const outside = '../outside.txt'
  const oid = 'a'.repeat(40)
  it.each<[string, (commands: RuntimeGitCommands) => Promise<unknown>]>([
    ['stage', (commands) => commands.stageRuntimeGitPath('id:wt-1', outside)],
    ['unstage', (commands) => commands.unstageRuntimeGitPath('id:wt-1', outside)],
    ['discard', (commands) => commands.discardRuntimeGitPath('id:wt-1', outside)],
    ['absolute discard', (commands) => commands.discardRuntimeGitPath('id:wt-1', '/etc/passwd')],
    ['bulk stage', (commands) => commands.bulkStageRuntimeGitPaths('id:wt-1', [inside, outside])],
    [
      'bulk unstage',
      (commands) => commands.bulkUnstageRuntimeGitPaths('id:wt-1', [inside, outside])
    ],
    [
      'bulk discard',
      (commands) => commands.bulkDiscardRuntimeGitPaths('id:wt-1', [inside, outside])
    ],
    ['check ignored', (commands) => commands.checkRuntimeGitIgnoredPaths('id:wt-1', [outside])],
    ['blame', (commands) => commands.getRuntimeGitBlame('id:wt-1', outside)],
    ['diff', (commands) => commands.getRuntimeGitDiff('id:wt-1', outside, false)],
    [
      'diff old path',
      (commands) =>
        commands.getRuntimeGitDiff(
          'id:wt-1',
          inside,
          false,
          undefined,
          undefined,
          undefined,
          outside
        )
    ],
    [
      'branch diff',
      (commands) =>
        commands.getRuntimeGitBranchDiff('id:wt-1', { mergeBase: oid, headOid: oid }, outside)
    ],
    [
      'commit diff',
      (commands) =>
        commands.getRuntimeGitCommitDiff('id:wt-1', { commitOid: oid, filePath: outside })
    ],
    [
      'commit diff of the worktree root',
      (commands) => commands.getRuntimeGitCommitDiff('id:wt-1', { commitOid: oid, filePath: '/' })
    ],
    ['remote file URL', (commands) => commands.getRuntimeGitRemoteFileUrl('id:wt-1', outside, 1)]
  ])('refuses a path outside the worktree for %s', async (_operation, run) => {
    await expect(run(makeCommands('/workspace/repo'))).rejects.toThrow('invalid_relative_path')
    expect(mocks.discardChanges).not.toHaveBeenCalled()
  })

  it.each([
    ['nothing is staged', null, 'No staged changes to summarize.'],
    ['the staged read fails', new Error('fatal: /secret/repo'), 'Failed to read staged changes.']
  ])('does not generate a commit message when %s', async (_case, outcome, error) => {
    mocks.resolveCommitMessageSettings.mockReturnValue({
      ok: true,
      params: { agentId: 'codex', model: 'gpt-5.4-mini' }
    })
    if (outcome) {
      mocks.getStagedCommitContext.mockRejectedValue(outcome)
    } else {
      mocks.getStagedCommitContext.mockResolvedValue(null)
    }

    await expect(
      makeCommands('/workspace/repo').generateRuntimeCommitMessage('id:wt-1')
    ).resolves.toEqual({ success: false, error })
    expect(mocks.generateCommitMessageFromContext).not.toHaveBeenCalled()
  })

  it('returns a sanitized error when agent account preparation fails', async () => {
    mocks.resolveCommitMessageSettings.mockReturnValue({
      ok: true,
      params: { agentId: 'codex', model: 'gpt-5.4-mini' }
    })
    mocks.getStagedCommitContext.mockResolvedValue({
      branch: 'main',
      stagedSummary: 'M\tREADME.md',
      stagedPatch: '+hello'
    })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget('/workspace/repo'),
      getRuntimeSettings: () => ({}) as GlobalSettings,
      getCommitMessageAgentEnvironment: () => ({
        prepareForCodexLaunch: () => {
          throw new Error('failed to read /Users/alice/.codex/auth.json')
        }
      })
    })

    await expect(commands.generateRuntimeCommitMessage('id:wt-1')).resolves.toEqual({
      success: false,
      error: 'Failed to prepare the selected agent account for commit message generation.'
    })
    expect(mocks.generateCommitMessageFromContext).not.toHaveBeenCalled()
  })

  it('never cancels local generation for an SSH worktree at the same path', async () => {
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => ({
        worktree: makeWorktree('/remote/repo'),
        executionHostId: 'ssh:conn-1'
      }),
      getRuntimeSettings: () => ({}) as GlobalSettings
    })

    await commands.cancelRuntimeGenerateCommitMessage('id:wt-1')
    await commands.cancelRuntimeGeneratePullRequestFields('id:wt-1')

    expect(mocks.cancelGenerateCommitMessageLocal).not.toHaveBeenCalled()
    expect(mocks.cancelGeneratePullRequestFieldsLocal).not.toHaveBeenCalled()
  })

  it('falls back to the saved agent command override for model discovery', async () => {
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget('/workspace/repo'),
      getRuntimeSettings: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: discovery reads only the command overrides.
        ({ agentCmdOverrides: { codex: 'npx codex' } }) as unknown as GlobalSettings
    })

    await commands.discoverRuntimeCommitMessageModels('id:wt-1', 'codex')

    expect(mocks.discoverCommitMessageModelsLocal).toHaveBeenCalledWith(
      'codex',
      undefined,
      'npx codex',
      { cwd: '/workspace/repo' }
    )
  })

  it('refuses SSH model discovery without discovering locally', async () => {
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => ({
        worktree: makeWorktree('/remote/repo'),
        executionHostId: 'ssh:conn-1'
      }),
      getRuntimeSettings: () => ({}) as GlobalSettings
    })

    await expect(commands.discoverRuntimeCommitMessageModels('id:wt-1', 'cursor')).resolves.toEqual(
      {
        success: false,
        error: 'No git provider for connection "conn-1"'
      }
    )
    expect(mocks.discoverCommitMessageModelsLocal).not.toHaveBeenCalled()
  })

  it('adds the looked-up linked issue details to the pull-request context', async () => {
    const context = { base: 'main', branch: 'feature/login', patch: '+hello' }
    const linkedIssueDetails = { provider: 'github', number: 123, title: 'Improve generation' }
    mocks.getPullRequestDraftContext.mockResolvedValue(context)
    mocks.loadPullRequestLinkedIssue.mockResolvedValue(linkedIssueDetails)
    mocks.generatePullRequestFieldsFromContext.mockResolvedValue({ success: true, fields: {} })
    const commands = new RuntimeGitCommands({
      resolveRuntimeGitTarget: async () => localTarget('/workspace/repo', 123),
      getRuntimeSettings: () => ({}) as GlobalSettings
    })

    await commands.generateRuntimePullRequestFields(
      'id:wt-1',
      { base: 'main', title: '', body: '', draft: false, provider: 'github' },
      { sourceControlAiResolvedParams: { agentId: 'codex' as const, model: 'gpt-5.5' } }
    )

    expect(mocks.generatePullRequestFieldsFromContext.mock.calls[0][0]).toEqual({
      ...context,
      linkedIssue: 123,
      provider: 'github',
      linkedIssueDetails
    })
  })
})
