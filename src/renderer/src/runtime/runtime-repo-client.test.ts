// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getRuntimeRepoBaseRefDefault,
  searchRuntimeRepoBaseRefDetails,
  searchRuntimeRepoBaseRefs
} from './runtime-repo-client'

const localCall = vi.fn()
const runtimeCall = vi.fn()

beforeEach(() => {
  localCall.mockReset()
  runtimeCall.mockReset()
  vi.stubGlobal('window', {
    api: {
      runtime: { call: localCall },
      runtimeEnvironments: {
        call: runtimeCall
      }
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('runtime repo client search bounds', () => {
  it('rejects oversized local base-ref searches before RPC', async () => {
    await expect(
      searchRuntimeRepoBaseRefs('local', 'repo-1', 'x'.repeat(3 * 1024), 20)
    ).resolves.toEqual([])

    expect(localCall).not.toHaveBeenCalled()
    expect(runtimeCall).not.toHaveBeenCalled()
  })

  it('rejects oversized runtime base-ref detail searches before RPC', async () => {
    await expect(
      searchRuntimeRepoBaseRefDetails(
        'runtime:env-1',
        'repo-1',
        'secret-token-value'.repeat(256),
        20
      )
    ).resolves.toEqual([])

    expect(localCall).not.toHaveBeenCalled()
    expect(runtimeCall).not.toHaveBeenCalled()
  })

  it('names the selected SSH host to this machine', async () => {
    localCall.mockResolvedValue({ id: 'local', ok: true, result: { refs: ['origin/main'] } })

    await getRuntimeRepoBaseRefDefault('ssh:server', 'same-repo')
    await searchRuntimeRepoBaseRefs('ssh:server', 'same-repo', 'main', 20)

    expect(localCall.mock.calls.map(([args]) => [args.method, args.params])).toEqual([
      ['repo.baseRefDefault', { repo: 'same-repo', repoHostId: 'ssh:server' }],
      ['repo.searchRefs', { repo: 'same-repo', repoHostId: 'ssh:server', query: 'main', limit: 20 }]
    ])
  })
})
