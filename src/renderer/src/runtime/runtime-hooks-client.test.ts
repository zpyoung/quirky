import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkRuntimeHooks,
  inspectRuntimeSetupScriptImports,
  readRuntimeIssueCommand,
  writeRuntimeIssueCommand
} from './runtime-hooks-client'
import {
  createCompatibleRuntimeStatusResponseIfNeeded,
  type RuntimeEnvironmentCallRequest
} from './runtime-compatibility-test-fixture'
import type { ExecutionHostId } from '../../../shared/execution-host'
import { clearRuntimeCompatibilityCacheForTests } from './runtime-rpc-client'

const runtimeEnvironmentCall = vi.fn()
const runtimeEnvironmentTransportCall = vi.fn()
const runtimeCall = vi.fn()

beforeEach(() => {
  clearRuntimeCompatibilityCacheForTests()
  runtimeEnvironmentCall.mockReset()
  runtimeEnvironmentTransportCall.mockReset()
  runtimeCall.mockReset()
  runtimeEnvironmentTransportCall.mockImplementation((args: RuntimeEnvironmentCallRequest) => {
    return createCompatibleRuntimeStatusResponseIfNeeded(args) ?? runtimeEnvironmentCall(args)
  })
  const reply = {
    id: 'rpc-1',
    ok: true,
    result: { ok: true },
    _meta: { runtimeId: 'runtime-1' }
  }
  runtimeCall.mockResolvedValue(reply)
  runtimeEnvironmentCall.mockResolvedValue(reply)
  vi.stubGlobal('window', {
    api: {
      runtime: { call: runtimeCall },
      runtimeEnvironments: { call: runtimeEnvironmentTransportCall }
    }
  })
})

async function runEveryHookOperation(hostId: ExecutionHostId): Promise<void> {
  await checkRuntimeHooks(hostId, 'repo-1')
  await inspectRuntimeSetupScriptImports(hostId, 'repo-1')
  await readRuntimeIssueCommand(hostId, 'repo-1')
  await writeRuntimeIssueCommand(hostId, 'repo-1', 'Fix it')
}

const operations = [
  ['repo.hooksCheck', {}],
  ['repo.setupScriptImports', {}],
  ['repo.issueCommandRead', {}],
  ['repo.issueCommandWrite', { content: 'Fix it' }]
] as const

describe('runtime hooks client', () => {
  it.each(['local', 'ssh:server'] as const)(
    'names the %s repo owner to this machine',
    async (hostId) => {
      await runEveryHookOperation(hostId)

      expect(runtimeCall.mock.calls.map(([args]) => [args.method, args.params])).toEqual(
        operations.map(([method, extra]) => [
          method,
          { repo: 'repo-1', repoHostId: hostId, ...extra }
        ])
      )
      expect(runtimeEnvironmentCall).not.toHaveBeenCalled()
    }
  )

  it('routes hook operations through the repo owner runtime environment', async () => {
    await runEveryHookOperation('runtime:env-1')

    expect(runtimeEnvironmentCall.mock.calls.map(([args]) => args)).toEqual(
      operations.map(([method, extra]) => ({
        selector: 'env-1',
        method,
        params: { repo: 'repo-1', ...extra },
        timeoutMs: 15_000
      }))
    )
    expect(runtimeCall).not.toHaveBeenCalled()
  })
})
