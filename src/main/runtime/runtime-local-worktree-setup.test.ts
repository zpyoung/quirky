import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import { getDefaultRepoHookSettings } from '../../shared/constants'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { PersistedTrustedQuirkyHooks } from '../../shared/quirky-yaml-hook-types'

const setupCommand = 'pnpm install'
const approvedSetupHash = createHash('sha256').update(setupCommand).digest('hex')

const runResolvedHook = vi.hoisted(() => vi.fn())
const loadHooks = vi.hoisted(() => vi.fn())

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
  request: Pick<
    RuntimeManagedWorktreeCreateArgs,
    'setupDecision' | 'approvedSetupHash' | 'unattendedWorkerSetup' | 'runHooks' | 'cliProvenance'
  > = {},
  trusted?: PersistedTrustedQuirkyHooks,
  repo: Repo = askRepo
) {
  return prepareRuntimeLocalWorktreeSetup({
    request: { repoSelector: 'repo-1', name: 'app', ...request },
    repo,
    worktreePath: '/worktrees/app',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settings are read only by the setup runner, which this in-process path never builds.
    settings: {} as never,
    runtimeTarget: undefined,
    shouldUseSetupRunner: false,
    trusted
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

  it.each(['run', 'inherit', 'skip'] as const)(
    'does not use worktree approval preferences for unattended setup=%s',
    async (setupDecision) => {
      const tabs = [{ title: 'Docs', command: 'echo docs' }, { title: 'Shell' }]
      loadHooks.mockReturnValue({ scripts: { setup: setupCommand }, defaultTabs: tabs })
      const result = await prepare(
        { setupDecision, unattendedWorkerSetup: true },
        { [askRepo.id]: { all: { approvedAt: 1 } } }
      )

      expect(result).toMatchObject({
        effectiveDecision: 'skip',
        shouldRunSetup: false,
        defaultTabs: { tabs: [{ title: 'Shell' }], runCommands: false }
      })
      expect(runResolvedHook).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['the matching hash of the checkout, supplied by the worker', { approvedSetupHash }],
    ['the legacy run-hooks activation', { runHooks: true }],
    [
      'a CLI create that asked to run',
      { cliProvenance: { kind: 'created-by-cli' as const, createdAt: 1 } }
    ]
  ])('lets no worker input approve unattended setup: %s', async (_label, input) => {
    const tabs = [{ title: 'Docs', command: 'echo docs' }, { title: 'Shell' }]
    loadHooks.mockReturnValue({ scripts: { setup: setupCommand }, defaultTabs: tabs })

    const result = await prepare({ setupDecision: 'run', unattendedWorkerSetup: true, ...input })

    expect(result).toMatchObject({
      effectiveDecision: 'skip',
      shouldRunSetup: false,
      warning: expect.stringContaining('unapproved commands'),
      defaultTabs: { tabs: [{ title: 'Shell' }], runCommands: false }
    })
    expect(result.setupTrustMismatch).toBeUndefined()
    expect(runResolvedHook).not.toHaveBeenCalled()
  })

  it("runs only the host's own setup script when its policy ignores shared commands", async () => {
    const hostSettings = getDefaultRepoHookSettings()
    const localOnlyRepo: Repo = {
      ...askRepo,
      hookSettings: {
        ...hostSettings,
        setupRunPolicy: 'ask',
        commandSourcePolicy: 'local-only',
        scripts: { ...hostSettings.scripts, setup: 'echo host setup' }
      }
    }
    loadHooks.mockReturnValue({
      scripts: { setup: setupCommand },
      defaultTabs: [{ title: 'Docs', command: 'echo docs' }, { title: 'Shell' }]
    })

    const result = await prepare(
      { setupDecision: 'run', unattendedWorkerSetup: true },
      undefined,
      localOnlyRepo
    )

    expect(result).toMatchObject({ effectiveDecision: 'run', shouldRunSetup: true })
    expect(result.defaultTabs).toEqual({ tabs: [{ title: 'Shell' }], runCommands: false })
    expect(runResolvedHook).toHaveBeenCalledExactlyOnceWith(
      'setup',
      '/worktrees/app',
      localOnlyRepo,
      'echo host setup',
      { portBlock: undefined }
    )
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
