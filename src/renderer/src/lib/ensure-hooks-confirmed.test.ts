import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import type { PersistedTrustedQuirkyHooks } from '../../../shared/quirky-yaml-hook-types'
import {
  __resetTrustPromptChainForTests,
  ensureHooksApproved,
  ensureHooksConfirmed,
  readAndConfirmRuntimeIssueCommand
} from './ensure-hooks-confirmed'
import { hashQuirkyHookScript } from './quirky-hook-trust'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from '@/runtime/runtime-compatibility-test-fixture'
import { localRuntimeApi } from '@/runtime/local-runtime-call.test-fixture'
import { clearRuntimeCompatibilityCacheForTests } from '@/runtime/runtime-rpc-client'

const hooksCheckMock = vi.fn()
const readIssueCommandMock = vi.fn()
const runtimeEnvironmentCallMock = vi.fn()
const runtimeEnvironmentTransportCallMock = vi.fn()

function installHooksApiMock(): void {
  vi.stubGlobal('window', {
    api: {
      runtime: localRuntimeApi({
        'repo.hooksCheck': hooksCheckMock,
        'repo.issueCommandRead': readIssueCommandMock
      }),
      runtimeEnvironments: {
        call: runtimeEnvironmentTransportCallMock
      }
    }
  })
}

type PendingPrompt = {
  modal: string
  data: Record<string, unknown>
  resolve: (decision: 'run' | 'skip') => void
}

function createTestState(overrides?: Partial<AppState>): {
  state: AppState
  pending: PendingPrompt[]
} {
  const pending: PendingPrompt[] = []
  const trust: PersistedTrustedQuirkyHooks = {}
  const state = {
    trustedQuirkyHooks: trust,
    repos: [{ id: 'repo-1', displayName: 'Repo One' }],
    openModal: (modal: string, data: Record<string, unknown>) => {
      pending.push({ modal, data, resolve: data.onResolve as (d: 'run' | 'skip') => void })
    },
    ...overrides
  } as unknown as AppState
  return { state, pending }
}

describe('ensureHooksConfirmed', () => {
  beforeEach(() => {
    hooksCheckMock.mockReset()
    readIssueCommandMock.mockReset()
    runtimeEnvironmentCallMock.mockReset()
    runtimeEnvironmentTransportCallMock.mockReset()
    runtimeEnvironmentTransportCallMock.mockImplementation(
      (args: RuntimeEnvironmentCallRequest) => {
        return (
          createCompatibleRuntimeStatusResponseIfNeeded(args) ?? runtimeEnvironmentCallMock(args)
        )
      }
    )
    clearRuntimeCompatibilityCacheForTests()
    installHooksApiMock()
    __resetTrustPromptChainForTests()
  })

  it('short-circuits to run when the persisted content hash matches the current script', async () => {
    const { state, pending } = createTestState()
    const script = 'pnpm install'
    const hash = await hashQuirkyHookScript(script)
    state.trustedQuirkyHooks['repo-1'] = {
      setup: { contentHash: hash, approvedAt: 1 }
    }
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: { scripts: { setup: script } },
      mayNeedUpdate: false
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'setup')

    expect(decision).toBe('run')
    expect(pending).toHaveLength(0)
  })

  it('returns the hash of the approved setup content, empty content included', async () => {
    const { state } = createTestState()
    hooksCheckMock.mockResolvedValue({ hasHooks: false, hooks: null, mayNeedUpdate: false })

    const approval = await ensureHooksApproved(state, 'repo-1', 'setup')

    expect(approval).toEqual({
      decision: 'run',
      approvedContentHash: await hashQuirkyHookScript('')
    })
  })

  it('reuses a repository’s remembered automation approval but reviews newly changed commands', async () => {
    const { state, pending } = createTestState()
    const approved = 'printf approved'
    const hash = await hashQuirkyHookScript(approved)
    const inspect = { baseRef: 'topic', automationSetup: true }
    const check = (setup: string, approvedAutomationSetupHash?: string) =>
      hooksCheckMock.mockResolvedValue({
        status: 'ok',
        hasHooks: true,
        hooks: { scripts: { setup } },
        mayNeedUpdate: false,
        approvedAutomationSetupHash
      })
    const approve = () =>
      ensureHooksApproved(state, 'repo-1', 'setup', undefined, undefined, undefined, inspect)

    check(approved, hash)
    await expect(approve()).resolves.toEqual({ decision: 'run', approvedContentHash: hash })
    expect(pending).toHaveLength(0)

    check('printf changed')
    const waiting = approve()
    await vi.waitFor(() =>
      expect(pending[0]?.data).toMatchObject({ scriptContent: 'printf changed' })
    )
    pending[0].resolve('run')
    await expect(waiting).resolves.toEqual({
      decision: 'run',
      approvedContentHash: await hashQuirkyHookScript('printf changed')
    })
  })

  it('sends no hash when the whole repo is trusted', async () => {
    const { state } = createTestState()
    state.trustedQuirkyHooks['repo-1'] = { all: { approvedAt: 1 } }

    expect(await ensureHooksApproved(state, 'repo-1', 'setup')).toEqual({ decision: 'run' })
  })

  it('re-prompts when the script content differs from the persisted hash', async () => {
    const { state, pending } = createTestState()
    const staleHash = await hashQuirkyHookScript('old script')
    state.trustedQuirkyHooks['repo-1'] = {
      setup: { contentHash: staleHash, approvedAt: 1 }
    }
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: { scripts: { setup: 'new script' } },
      mayNeedUpdate: false
    })

    const promise = ensureHooksConfirmed(state, 'repo-1', 'setup')

    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(pending[0].data.scriptContent).toBe('new script')
    // The dialog uses this flag to tell the user we're re-prompting *because*
    // quirky.yaml changed, not because they've never approved this hook.
    expect(pending[0].data.previouslyApproved).toBe(true)

    pending[0].resolve('run')
    await expect(promise).resolves.toBe('run')
  })

  it('includes default tab commands in the setup trust prompt', async () => {
    const { state, pending } = createTestState()
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: {
        scripts: { setup: 'pnpm install' },
        defaultTabs: [
          { title: 'Server', command: 'pnpm dev' },
          { title: 'Notes' },
          { command: 'codex' }
        ]
      },
      mayNeedUpdate: false
    })

    const promise = ensureHooksConfirmed(state, 'repo-1', 'setup')

    await vi.waitFor(() => expect(pending).toHaveLength(1))
    const expectedContent =
      'pnpm install\n\n# defaultTabs[1] Server\npnpm dev\n\n# defaultTabs[3]\ncodex'
    expect(pending[0].data.scriptContent).toBe(expectedContent)
    expect(pending[0].data.contentHash).toBe(await hashQuirkyHookScript(expectedContent))

    pending[0].resolve('skip')
    await expect(promise).resolves.toBe('skip')
  })

  it('prompts for VM recipes using the recipe lifecycle declarations', async () => {
    const { state, pending } = createTestState()
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: {
        environmentRecipes: [
          {
            id: 'cloud-sandbox',
            name: 'Cloud Sandbox',
            description: 'Starts a per-workspace VM.',
            create: './scripts/start-vm.sh',
            suspend: './scripts/suspend-vm.sh',
            resume: './scripts/resume-vm.sh',
            destroy: './scripts/destroy-vm.sh'
          }
        ]
      },
      mayNeedUpdate: false
    })

    const promise = ensureHooksConfirmed(state, 'repo-1', 'vmRecipe')

    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(pending[0].data.scriptKind).toBe('vmRecipe')
    expect(pending[0].data.scriptContent).toContain('# environmentRecipes.cloud-sandbox')
    expect(pending[0].data.scriptContent).toContain('create: ./scripts/start-vm.sh')
    expect(pending[0].data.scriptContent).toContain('suspend: ./scripts/suspend-vm.sh')
    expect(pending[0].data.scriptContent).toContain('resume: ./scripts/resume-vm.sh')
    expect(pending[0].data.scriptContent).toContain('destroy: ./scripts/destroy-vm.sh')

    pending[0].resolve('run')
    await expect(promise).resolves.toBe('run')
  })

  it('returns run without inspecting hooks when the repo is always trusted', async () => {
    const { state, pending } = createTestState()
    state.trustedQuirkyHooks['repo-1'] = {
      all: { approvedAt: 1 }
    }
    hooksCheckMock.mockRejectedValue(new Error('boom'))

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'setup')

    expect(decision).toBe('run')
    expect(hooksCheckMock).not.toHaveBeenCalled()
    expect(pending).toHaveLength(0)
  })

  it('returns run without prompting when no script of that kind is configured', async () => {
    const { state, pending } = createTestState()
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: { scripts: {} },
      mayNeedUpdate: false
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'archive')

    expect(decision).toBe('run')
    expect(pending).toHaveLength(0)
  })

  it('checks SSH repo hooks on this machine even when a runtime is focused', async () => {
    const { state, pending } = createTestState({
      settings: { activeRuntimeEnvironmentId: 'env-1' },
      repos: [
        {
          id: 'repo-1',
          displayName: 'Repo One',
          connectionId: 'ssh-1'
        }
      ]
    } as unknown as Partial<AppState>)
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: { scripts: {} },
      mayNeedUpdate: false
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'archive')

    expect(decision).toBe('run')
    expect(hooksCheckMock).toHaveBeenCalledWith({ repo: 'repo-1', repoHostId: 'ssh:ssh-1' })
    expect(pending).toHaveLength(0)
  })

  it('inspects the requested host when duplicate repo ids exist', async () => {
    const { state } = createTestState({
      settings: { activeRuntimeEnvironmentId: 'env-1' },
      trustedQuirkyHooks: { 'repo-1': { all: { approvedAt: 1 } } },
      repos: [
        { id: 'repo-1', displayName: 'Runtime', executionHostId: 'runtime:env-1' },
        { id: 'repo-1', displayName: 'SSH', connectionId: 'ssh-1' }
      ]
    } as unknown as Partial<AppState>)
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: { scripts: {} },
      mayNeedUpdate: false
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'archive', 'ssh:ssh-1')

    expect(decision).toBe('run')
    expect(hooksCheckMock).toHaveBeenCalledWith({ repo: 'repo-1', repoHostId: 'ssh:ssh-1' })
    expect(runtimeEnvironmentCallMock).not.toHaveBeenCalled()
  })

  it('refuses to pick a host when the repo id is on two hosts and none is given', async () => {
    const { state, pending } = createTestState()
    Object.assign(state, {
      repos: [
        { id: 'repo-1', displayName: 'Runtime', executionHostId: 'runtime:env-1' },
        { id: 'repo-1', displayName: 'Local', executionHostId: 'local' }
      ]
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'setup')

    expect(decision).toBe('skip')
    expect(hooksCheckMock).not.toHaveBeenCalled()
    expect(runtimeEnvironmentCallMock).not.toHaveBeenCalled()
    expect(pending).toHaveLength(0)
  })

  it('checks runtime-owned repo hooks through the repo owner runtime', async () => {
    const { state, pending } = createTestState({
      settings: { activeRuntimeEnvironmentId: 'focused-env' },
      repos: [
        {
          id: 'repo-1',
          displayName: 'Repo One',
          executionHostId: 'runtime:owner-env'
        }
      ]
    } as unknown as Partial<AppState>)
    runtimeEnvironmentCallMock.mockResolvedValue({
      id: 'rpc-hooks',
      ok: true,
      result: {
        hasHooks: true,
        hooks: { scripts: {} },
        mayNeedUpdate: false
      },
      _meta: { runtimeId: 'runtime-owner' }
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'archive')

    expect(decision).toBe('run')
    expect(runtimeEnvironmentCallMock).toHaveBeenCalledWith({
      selector: 'owner-env',
      method: 'repo.hooksCheck',
      params: { repo: 'repo-1' },
      timeoutMs: 15_000
    })
    expect(hooksCheckMock).not.toHaveBeenCalled()
    expect(pending).toHaveLength(0)
  })

  it('does not prompt for quirky.yaml when the repo uses local commands only', async () => {
    const { state, pending } = createTestState({
      repos: [
        {
          id: 'repo-1',
          path: '/repo-1',
          displayName: 'Repo One',
          badgeColor: 'blue',
          addedAt: 1,
          hookSettings: {
            mode: 'auto',
            commandSourcePolicy: 'local-only',
            scripts: { setup: 'echo local', archive: '' }
          }
        }
      ]
    } as Partial<AppState>)
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: { scripts: { setup: 'echo shared' } },
      mayNeedUpdate: false
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'setup')

    expect(decision).toBe('run')
    expect(hooksCheckMock).not.toHaveBeenCalled()
    expect(pending).toHaveLength(0)
  })

  it('does not prompt for quirky.yaml when local commands are the implicit default', async () => {
    const { state, pending } = createTestState({
      repos: [
        {
          id: 'repo-1',
          path: '/repo-1',
          displayName: 'Repo One',
          badgeColor: 'blue',
          addedAt: 1,
          hookSettings: {
            mode: 'auto',
            scripts: { setup: 'echo local', archive: '' }
          }
        }
      ]
    } as Partial<AppState>)
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: { scripts: { setup: 'echo shared' } },
      mayNeedUpdate: false
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'setup')

    expect(decision).toBe('run')
    expect(hooksCheckMock).not.toHaveBeenCalled()
    expect(pending).toHaveLength(0)
  })

  it('returns run without prompting when issueCommand source is local (user-owned)', async () => {
    const { state, pending } = createTestState()
    readIssueCommandMock.mockResolvedValue({
      source: 'local',
      localUntracked: true,
      sharedContent: null,
      localContent: 'user content',
      effectiveContent: 'user content',
      localFilePath: ''
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'issueCommand')

    expect(decision).toBe('run')
    expect(pending).toHaveLength(0)
  })

  it('prompts for a committed local issueCommand because it came from the repo', async () => {
    const { state, pending } = createTestState()
    readIssueCommandMock.mockResolvedValue({
      source: 'local',
      sharedContent: null,
      localContent: 'committed content',
      effectiveContent: 'committed content',
      localFilePath: ''
    })

    const decision = ensureHooksConfirmed(state, 'repo-1', 'issueCommand')
    await vi.waitFor(() => expect(pending).toHaveLength(1))

    expect(pending[0].data.scriptContent).toBe('committed content')
    pending[0].resolve('skip')
    expect(await decision).toBe('skip')
  })

  it('still honors local issueCommand overrides when shared inspection reports an error', async () => {
    const { state, pending } = createTestState()
    readIssueCommandMock.mockResolvedValue({
      status: 'error',
      source: 'local',
      localUntracked: true,
      sharedContent: null,
      localContent: 'user content',
      effectiveContent: 'user content',
      localFilePath: ''
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'issueCommand')

    expect(decision).toBe('run')
    expect(pending).toHaveLength(0)
  })

  it('forwards the explicit host to issueCommand inspection when repo ids collide', async () => {
    const { state } = createTestState({
      repos: [
        { id: 'repo-1', displayName: 'Local Row' },
        { id: 'repo-1', displayName: 'SSH Row', connectionId: 'server' }
      ]
    } as unknown as Partial<AppState>)
    readIssueCommandMock.mockResolvedValue({
      source: 'local',
      localUntracked: true,
      sharedContent: null,
      localContent: 'user content',
      effectiveContent: 'user content',
      localFilePath: ''
    })

    await ensureHooksConfirmed(state, 'repo-1', 'issueCommand', 'ssh:server')

    expect(readIssueCommandMock).toHaveBeenCalledWith({ repoId: 'repo-1', hostId: 'ssh:server' })
  })

  it('approves and returns the exact issue-command bytes from one host-qualified read', async () => {
    const { state, pending } = createTestState({
      repos: [
        { id: 'repo-1', displayName: 'Local Row' },
        { id: 'repo-1', displayName: 'SSH Row', connectionId: 'server' }
      ]
    } as unknown as Partial<AppState>)
    readIssueCommandMock
      .mockResolvedValueOnce({
        status: 'ok',
        source: 'shared',
        sharedContent: 'approved bytes',
        localContent: null,
        effectiveContent: 'approved bytes',
        localFilePath: ''
      })
      .mockResolvedValueOnce({
        status: 'ok',
        source: 'shared',
        sharedContent: 'changed bytes',
        localContent: null,
        effectiveContent: 'changed bytes',
        localFilePath: ''
      })

    const promise = readAndConfirmRuntimeIssueCommand(state, 'repo-1', 'ssh:server')

    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(pending[0].data.scriptContent).toBe('approved bytes')
    pending[0].resolve('run')

    await expect(promise).resolves.toMatchObject({
      template: 'approved bytes',
      trustDecision: 'run'
    })
    expect(readIssueCommandMock).toHaveBeenCalledTimes(1)
    expect(readIssueCommandMock).toHaveBeenCalledWith({
      repoId: 'repo-1',
      hostId: 'ssh:server'
    })
  })

  it('does not reuse repo-wide trust across duplicate execution hosts', async () => {
    const { state, pending } = createTestState({
      trustedQuirkyHooks: { 'repo-1': { all: { approvedAt: 1 } } },
      repos: [
        { id: 'repo-1', displayName: 'Runtime', executionHostId: 'runtime:env-1' },
        { id: 'repo-1', displayName: 'SSH', connectionId: 'server' }
      ]
    } as unknown as Partial<AppState>)
    readIssueCommandMock.mockResolvedValue({
      status: 'ok',
      source: 'shared',
      sharedContent: 'host-specific bytes',
      localContent: null,
      effectiveContent: 'host-specific bytes',
      localFilePath: ''
    })

    const promise = readAndConfirmRuntimeIssueCommand(state, 'repo-1', 'ssh:server')

    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0].resolve('skip')
    await expect(promise).resolves.toMatchObject({ trustDecision: 'skip' })
  })

  it('does not open a trust prompt after its composer is cancelled mid-read', async () => {
    const { state, pending } = createTestState()
    let cancelled = false
    let resolveRead: (result: Record<string, unknown>) => void = () => undefined
    readIssueCommandMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve
        })
    )

    const promise = readAndConfirmRuntimeIssueCommand(state, 'repo-1', 'local', () => cancelled)
    cancelled = true
    resolveRead({
      status: 'ok',
      source: 'shared',
      sharedContent: 'late bytes',
      localContent: null,
      effectiveContent: 'late bytes',
      localFilePath: ''
    })

    await expect(promise).resolves.toMatchObject({ trustDecision: 'skip' })
    expect(pending).toHaveLength(0)
  })

  it('fails closed when issueCommand inspection reports an error status', async () => {
    const { state, pending } = createTestState()
    readIssueCommandMock.mockResolvedValue({
      status: 'error',
      source: 'none',
      sharedContent: null,
      localContent: null,
      effectiveContent: null,
      localFilePath: ''
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'issueCommand')

    expect(decision).toBe('skip')
    expect(pending).toHaveLength(0)
  })

  it('opens a modal with the computed content hash and resolves with the user decision', async () => {
    const { state, pending } = createTestState()
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: { scripts: { setup: 'pnpm install' } },
      mayNeedUpdate: false
    })

    const promise = ensureHooksConfirmed(state, 'repo-1', 'setup')

    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(pending[0].data).toMatchObject({
      repoId: 'repo-1',
      repoName: 'Repo One',
      scriptKind: 'setup',
      scriptContent: 'pnpm install',
      contentHash: await hashQuirkyHookScript('pnpm install'),
      previouslyApproved: false
    })

    pending[0].resolve('run')
    await expect(promise).resolves.toBe('run')
  })

  it('serializes overlapping prompts so a second call waits for the first to resolve', async () => {
    const { state, pending } = createTestState()
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: { scripts: { setup: 'pnpm install', archive: 'echo bye' } },
      mayNeedUpdate: false
    })

    const first = ensureHooksConfirmed(state, 'repo-1', 'setup')
    const second = ensureHooksConfirmed(state, 'repo-1', 'archive')

    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(pending[0].data.scriptKind).toBe('setup')

    pending[0].resolve('skip')
    await expect(first).resolves.toBe('skip')

    await vi.waitFor(() => expect(pending).toHaveLength(2))
    expect(pending[1].data.scriptKind).toBe('archive')

    pending[1].resolve('run')
    await expect(second).resolves.toBe('run')
  })

  it('lets a queued prompt for the same script see the approval recorded by the one before it', async () => {
    const created = createTestState()
    const { pending } = created
    let state = created.state
    hooksCheckMock.mockResolvedValue({
      hasHooks: true,
      hooks: { scripts: { archive: 'echo bye' } },
      mayNeedUpdate: false
    })

    const first = ensureHooksConfirmed(() => state, 'repo-1', 'archive')
    const second = ensureHooksConfirmed(() => state, 'repo-1', 'archive')

    await vi.waitFor(() => expect(pending).toHaveLength(1))
    // The store replaces its state when the dialog records trust, as zustand does.
    state = {
      ...state,
      trustedQuirkyHooks: {
        'repo-1': {
          archive: { contentHash: await hashQuirkyHookScript('echo bye'), approvedAt: 1 }
        }
      }
    }
    pending[0].resolve('run')

    await expect(first).resolves.toBe('run')
    await expect(second).resolves.toBe('run')
    expect(pending).toHaveLength(1)
  })

  it('fails closed when hook inspection throws', async () => {
    const { state, pending } = createTestState()
    hooksCheckMock.mockRejectedValue(new Error('boom'))

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'setup')

    expect(decision).toBe('skip')
    expect(pending).toHaveLength(0)
  })

  it('fails closed when hook inspection reports an error status', async () => {
    const { state, pending } = createTestState()
    hooksCheckMock.mockResolvedValue({
      status: 'error',
      hasHooks: false,
      hooks: null,
      mayNeedUpdate: false
    })

    const decision = await ensureHooksConfirmed(state, 'repo-1', 'setup')

    expect(decision).toBe('skip')
    expect(pending).toHaveLength(0)
  })
})
