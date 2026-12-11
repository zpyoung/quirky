import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuirkyHooks } from '../../shared/quirky-yaml-hook-types'
import type { Repo } from '../../shared/repo-types'
import { getDefaultRepoHookSettings } from '../../shared/constants'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

const setupCommand = 'pnpm install'
const approvedSetupHash = createHash('sha256').update(setupCommand).digest('hex')

const { loadHooks, runResolvedHook } = vi.hoisted(() => ({
  loadHooks: vi.fn<() => QuirkyHooks>(),
  runResolvedHook: vi.fn()
}))

vi.mock('../hooks', () => ({
  loadHooks,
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
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'setupDecision' | 'approvedSetupHash'> = {},
  repo = askRepo
) {
  return prepareRuntimeLocalWorktreeSetup({
    request: { repoSelector: 'repo-1', name: 'app', ...request },
    repo,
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
    loadHooks.mockReturnValue({ scripts: { setup: setupCommand } })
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
    const oldHash = createHash('sha256').update('npm install').digest('hex')
    const result = await prepare({ setupDecision: 'run', approvedSetupHash: oldHash })

    expect(result.setupTrustMismatch).toEqual({
      contentHash: approvedSetupHash,
      scriptContent: setupCommand
    })
    expect(result.shouldRunSetup).toBe(false)
    expect(runResolvedHook).not.toHaveBeenCalled()
  })

  it('does not run the hook or default-tab commands on explicit skip even with an exact approval', async () => {
    const hooks = {
      scripts: { setup: setupCommand },
      defaultTabs: [{ title: 'Shell' }, { title: 'Dev', command: 'pnpm dev' }]
    }
    loadHooks.mockReturnValue(hooks)
    const hash = createHash('sha256')
      .update(`${setupCommand}\n\n# defaultTabs[2] Dev\npnpm dev`)
      .digest('hex')
    const result = await prepare(
      { setupDecision: 'skip', approvedSetupHash: hash },
      {
        ...askRepo,
        hookSettings: { ...getDefaultRepoHookSettings(), setupRunPolicy: 'run-by-default' }
      }
    )

    expect(result).toMatchObject({
      effectiveDecision: 'skip',
      hookFound: true,
      shouldRunSetup: false,
      defaultTabs: { runCommands: false, tabs: hooks.defaultTabs }
    })
    expect(runResolvedHook).not.toHaveBeenCalled()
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
