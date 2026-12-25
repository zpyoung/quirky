import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import type { QuirkyHooks } from '../../shared/quirky-yaml-hook-types'
import { getSetupTrustContent } from '../../shared/quirky-hook-setup-config'
import { getDefaultRepoHookSettings } from '../../shared/constants'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

const setupCommand = 'pnpm install'

const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex')
const approvedSetupHash = sha256(setupCommand)
const runResolvedHook = vi.hoisted(() => vi.fn())
const hooks: QuirkyHooks = { scripts: { setup: setupCommand } }

vi.mock('../hooks', () => ({
  loadHooks: () => hooks,
  runResolvedHook
}))

import { prepareRuntimeLocalWorktreeSetup } from './runtime-local-worktree-setup'

const askRepo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'Repo',
  badgeColor: '#000000',
  addedAt: 0,
  hookSettings: { ...getDefaultRepoHookSettings(), setupRunPolicy: 'ask' }
}

function prepare(
  request: Pick<
    RuntimeManagedWorktreeCreateArgs,
    'setupDecision' | 'approvedSetupHash' | 'opensNoTabs'
  > = {}
) {
  return prepareRuntimeLocalWorktreeSetup({
    request: { repoSelector: 'repo-1', name: 'app', ...request },
    repo: askRepo,
    worktreePath: '/worktrees/app',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settings are read only by the setup runner, which this in-process path never builds.
    settings: {} as never,
    runtimeTarget: undefined,
    shouldUseSetupRunner: false
  })
}

describe('runtime create setup for a hook the new branch added', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    runResolvedHook.mockResolvedValue({ success: true, output: '' })
  })

  it('warns when an approved hook still needs a run decision', async () => {
    const result = await prepare({ approvedSetupHash })

    expect(result.shouldRunSetup).toBe(false)
    expect(result.warning).toContain('pass --setup run to run it')
    expect(runResolvedHook).not.toHaveBeenCalled()
  })

  it('refuses to run the checked-out command without approval', async () => {
    const result = await prepare({ setupDecision: 'run' })

    expect(result.shouldRunSetup).toBe(false)
    expect(result.warning).toContain('unapproved commands')
    expect(runResolvedHook).not.toHaveBeenCalled()
  })

  it('returns the changed commands for review without running them', async () => {
    const oldHash = sha256('npm install')
    const result = await prepare({ setupDecision: 'run', approvedSetupHash: oldHash })

    expect(result.setupTrustMismatch).toEqual({
      contentHash: approvedSetupHash,
      scriptContent: setupCommand
    })
    expect(result.shouldRunSetup).toBe(false)
    expect(runResolvedHook).not.toHaveBeenCalled()
  })

  it('runs the setup without the default tabs for a caller that works in it alone', async () => {
    hooks.defaultTabs = [{ title: 'Server', command: 'pnpm dev' }]
    onTestFinished(() => {
      delete hooks.defaultTabs
    })
    const approved = {
      setupDecision: 'run',
      approvedSetupHash: sha256(getSetupTrustContent(hooks))
    } as const
    expect((await prepare(approved)).defaultTabs).toMatchObject({ runCommands: true })

    const result = await prepare({ ...approved, opensNoTabs: true })
    expect(result.shouldRunSetup).toBe(true)
    expect(result.defaultTabs).toBeUndefined()
  })

  it('runs the approved command when the caller decided to', async () => {
    const result = await prepare({ setupDecision: 'run', approvedSetupHash })

    expect(result.shouldRunSetup).toBe(true)
    expect(runResolvedHook).toHaveBeenCalledExactlyOnceWith(
      'setup',
      '/worktrees/app',
      askRepo,
      setupCommand,
      { portBlock: undefined }
    )
  })
})
