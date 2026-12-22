import { afterEach, describe, expect, it, vi } from 'vitest'

const { getStatus } = vi.hoisted(() => ({ getStatus: vi.fn() }))
vi.mock('../git/status', () => ({ getStatus }))

import { ExecutionHostNotDispatchableError } from '../providers/execution-host-provider-dispatch'
import { createLocalGitProvider } from '../providers/local-git-provider'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import {
  normalizeRuntimeGitRelativePath,
  requireRuntimeGitProvider,
  runtimeGitRouteForTarget,
  type RuntimeGitTarget
} from './runtime-git-command-target'

const worktree = {
  id: 'wt-1',
  repoId: 'repo-1',
  path: '/srv/app',
  git: { path: '/srv/app', branch: 'main', isBare: false, isMainWorktree: false }
} as unknown as RuntimeGitTarget['worktree']

function target(overrides: Partial<RuntimeGitTarget>): RuntimeGitTarget {
  return { worktree, executionHostId: 'local', ...overrides }
}

describe('runtime Git target routing', () => {
  afterEach(() => {
    getStatus.mockReset()
  })

  it('answers `local` with a provider bound to this worktree, built per call', async () => {
    expect(runtimeGitRouteForTarget(target({}))).toEqual({
      kind: 'local',
      createProvider: createLocalGitProvider
    })
    const localTarget = target({})
    expect(requireRuntimeGitProvider(localTarget)).not.toBe(requireRuntimeGitProvider(localTarget))

    await requireRuntimeGitProvider(localTarget).getStatus('/srv/app')
    expect(getStatus).toHaveBeenCalledWith('/srv/app', {
      admissionTier: 'status'
    })
  })

  // Loss of contact is never evidence of locality (docs/reference/ssh-execution-boundary.md).
  it('keeps an ssh host remote instead of degrading it to local', () => {
    const route = runtimeGitRouteForTarget(target({ executionHostId: 'ssh:gone' }))

    expect(route).toEqual({ kind: 'ssh', connectionId: 'gone' })
    expect(() => requireRuntimeGitProvider(target({ executionHostId: 'ssh:gone' }))).toThrow(
      SshHostNotServedError
    )
    expect(getStatus).not.toHaveBeenCalled()
  })

  it('refuses a runtime host instead of routing it', () => {
    expect(() => runtimeGitRouteForTarget(target({ executionHostId: 'runtime:env-a' }))).toThrow(
      ExecutionHostNotDispatchableError
    )
    expect(() => requireRuntimeGitProvider(target({ executionHostId: 'runtime:env-a' }))).toThrow(
      ExecutionHostNotDispatchableError
    )
  })
})

describe('normalizeRuntimeGitRelativePath', () => {
  it('keeps a backslash that is part of a file name, so git acts on that file', () => {
    expect(normalizeRuntimeGitRelativePath('a\\b.txt', '/srv/app')).toBe('a\\b.txt')
  })

  it('still reads a backslash as a separator in a Windows worktree', () => {
    expect(normalizeRuntimeGitRelativePath('a\\b.txt', 'C:\\app')).toBe('a/b.txt')
  })

  it('refuses a path that names the whole worktree', () => {
    expect(() => normalizeRuntimeGitRelativePath('', '/srv/app')).toThrow('invalid_relative_path')
  })
})
