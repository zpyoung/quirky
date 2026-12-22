import { act } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'

const probe = vi.hoisted(() => ({
  start: vi.fn()
}))

vi.mock('../transport/runtime-capability-probe', () => ({
  startRuntimeCapabilityProbe: probe.start
}))

import {
  MOBILE_CODEX_RESET_CREDIT_CAPABILITY,
  readCodexResetCreditCapability,
  useCodexResetCreditCapability
} from './codex-reset-credit-capability'

afterEach(() => {
  probe.start.mockReset()
})

describe('readCodexResetCreditCapability', () => {
  it('enables reset only when the host explicitly advertises the contract', async () => {
    const client = rpcTestClient([
      rpcOk({ capabilities: ['mobile.tasks.v1', MOBILE_CODEX_RESET_CREDIT_CAPABILITY] })
    ])

    await expect(readCodexResetCreditCapability(client)).resolves.toBe(true)
    expect(client.sendRequest).toHaveBeenCalledWith('status.get')
  })

  it.each([
    rpcOk({ capabilities: ['mobile.tasks.v1'] }),
    rpcOk({ capabilities: 'accounts.codex-reset-credit.v1' }),
    rpcFail('unsupported', 'old-host')
  ])('fails closed for an unsupported or malformed host response', async (response) => {
    await expect(readCodexResetCreditCapability(rpcTestClient([response]))).resolves.toBe(false)
  })

  it('fails closed when the capability probe cannot complete', async () => {
    const sendRequest = vi.fn().mockRejectedValue(new Error('connection lost'))
    await expect(readCodexResetCreditCapability({ sendRequest })).resolves.toBe(false)
  })
})

describe('useCodexResetCreditCapability', () => {
  it('uses the reconnect-safe probe and cancels it on unmount', () => {
    const cancel = vi.fn()
    let publish: ((capabilities: readonly string[]) => void) | null = null
    probe.start.mockImplementation(
      (_client: RpcClient, onCapabilities: (capabilities: readonly string[]) => void) => {
        publish = onCapabilities
        return cancel
      }
    )
    const client = rpcTestClient([])
    const hook = mountHook(() => useCodexResetCreditCapability(client, true), undefined)
    expect(hook.current).toBe(false)

    act(() => publish?.([MOBILE_CODEX_RESET_CREDIT_CAPABILITY]))
    expect(hook.current).toBe(true)

    hook.unmount()
    expect(cancel).toHaveBeenCalledOnce()
  })
})
