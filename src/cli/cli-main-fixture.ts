/**
 * Drives the CLI's real `main` with the runtime client, pairing store and `child_process` mocked.
 * Import it before any other module that reaches the code under test.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { RuntimeClientError, RuntimeRpcFailureError } from './runtime/types'
import type { RuntimeClient } from './runtime/client'
import { useWorktreeAwarenessEnvironment } from './index-test-harness'
import { main } from './index'
import { buildWorktree, okFixture } from './test-fixtures'

const mocks = vi.hoisted(() => ({
  callMock: vi.fn(),
  streamMock: vi.fn<RuntimeClient['stream']>(async () => undefined),
  runtimeClientConstructorMock: vi.fn(),
  serveQuirkyAppMock: vi.fn(),
  getDefaultUserDataPathMock: vi.fn(() => '/tmp/quirky-user-data'),
  addEnvironmentFromPairingCodeMock: vi.fn(),
  listEnvironmentsMock: vi.fn(),
  spawnMock: vi.fn()
}))

vi.mock('./runtime-client', async () => {
  const { createRuntimeClientModuleMock } = await import('./index-test-harness.js')
  return createRuntimeClientModuleMock(mocks)
})

vi.mock('./runtime/environments', () => ({
  addEnvironmentFromPairingCode: mocks.addEnvironmentFromPairingCodeMock,
  listEnvironments: mocks.listEnvironmentsMock,
  removeEnvironment: vi.fn(),
  resolveEnvironment: vi.fn()
}))

vi.mock('child_process', async () => {
  const { createChildProcessModuleMock } = await import('./index-test-harness.js')
  return createChildProcessModuleMock(mocks.spawnMock)
})

export const {
  callMock,
  streamMock,
  runtimeClientConstructorMock,
  serveQuirkyAppMock,
  addEnvironmentFromPairingCodeMock,
  listEnvironmentsMock,
  spawnMock
} = mocks

/** Fresh mocks, environment, console capture and exit code for every test in the file. */
export function useCli(): void {
  const originalExitCode = process.exitCode
  useWorktreeAwarenessEnvironment(mocks)
  beforeEach(() => {
    process.exitCode = undefined
    streamMock.mockClear()
    streamMock.mockReset()
    streamMock.mockResolvedValue(undefined)
    runtimeClientConstructorMock.mockClear()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    process.exitCode = originalExitCode
  })
}

/** Runs a command line; pass an array when an argument contains a space or is empty. */
export function run(command: string | string[], cwd = '/tmp/repo'): Promise<void> {
  return main(typeof command === 'string' ? command.split(' ') : command, cwd)
}

/** Queues one successful RPC result per call, in order. */
export function reply(...results: unknown[]): void {
  for (const result of results) {
    callMock.mockResolvedValueOnce(okFixture('req', result))
  }
}

export function rejectNext(code: string, message: string): void {
  callMock.mockRejectedValueOnce(new RuntimeClientError(code, message))
}

export function rpcFailure(error: {
  code: string
  message: string
  data?: unknown
}): RuntimeRpcFailureError {
  return new RuntimeRpcFailureError({
    id: 'req',
    ok: false,
    error,
    _meta: { runtimeId: 'runtime-1' }
  })
}

export const calledMethods = (): unknown[] => callMock.mock.calls.map(([method]) => method)

export const stdout = (): string => vi.mocked(console.log).mock.calls.flat().join('\n')
export const stderr = (): string => vi.mocked(console.error).mock.calls.flat().join('\n')
export const logged = (index = 0): string => String(vi.mocked(console.log).mock.calls[index]?.[0])
export const loggedJson = (index = 0) => JSON.parse(logged(index))
export const lastJson = () => JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)?.[0]))

/** A bad invocation: refused with exit 2 before any request reaches the runtime. */
export async function expectUsageError(
  command: string | string[],
  message: string,
  cwd?: string
): Promise<void> {
  await run(command, cwd)
  expect(callMock).not.toHaveBeenCalled()
  // The CLI reports errors on stdout for --json callers and on stderr otherwise.
  expect(command.includes('--json') ? stdout() : stderr()).toContain(message)
  expect(process.exitCode).toBe(2)
}

export function worktree(path = '/tmp/repo', branch = 'main', repoId = 'repo-1') {
  return buildWorktree(path, branch, 'abc', repoId)
}

export function listing(...worktrees: ReturnType<typeof buildWorktree>[]) {
  return { worktrees, totalCount: worktrees.length, truncated: false }
}

/** What `worktree.create` answers when it has nothing to warn about. */
export function created(path = '/tmp/repo/child', branch = 'child', repoId = 'repo-1') {
  return { worktree: worktree(path, branch, repoId), lineage: null, warnings: [] }
}

/** `worktree.create` params for `--repo id:repo-1 --name <name>` with every optional flag absent. */
export function createParams(name: string, overrides: Record<string, unknown> = {}) {
  return {
    repo: 'id:repo-1',
    name,
    displayName: name,
    displayNameKind: 'user',
    baseBranch: undefined,
    linkedIssue: undefined,
    comment: undefined,
    runHooks: false,
    activate: false,
    parentWorktree: undefined,
    noParent: false,
    callerTerminalHandle: undefined,
    cliProvenanceRequest: {},
    ...overrides
  }
}

export function projectSetup(overrides: Record<string, unknown> = {}) {
  return {
    projectId: 'github:stablyai/orca',
    hostId: 'local',
    path: '/tmp/quirky',
    displayName: 'Quirky',
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}
