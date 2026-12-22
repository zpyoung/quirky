import { describe, expect, it } from 'vitest'
import type { RpcClient } from '../../transport/rpc-client'
import type { RpcResponse } from '../../transport/types'
import { createBridgePortPair, createFakeBridgePortPair } from './bridge-port-pair-test-harness'
import { createFakeRpcClient } from '../bridge-host-test-fakes'

/** A plain object rather than the recording fake, which the pair must carry just the same. */
function plainShellClient(record: string[]): RpcClient {
  return {
    ...createFakeRpcClient(),
    sendRequest: (method: string) => {
      record.push(method)
      return new Promise<RpcResponse>(() => {})
    }
  }
}

describe('the bridge port pair', () => {
  it('lands `init` on the page with no await, so a caller can mount in the same turn', () => {
    const pair = createFakeBridgePortPair()
    let rounds = 0
    while (pair.client.getShellSession() === null && rounds < 4) {
      pair.drainNow()
      rounds += 1
    }
    expect(pair.client.getShellSession()).toEqual({
      sessionId: 'session-a',
      buildId: 'build-a',
      grants: expect.anything(),
      route: expect.objectContaining({ pathname: expect.any(String) }),
      pageRoutes: expect.any(Array),
      pageRouteGrants: null,
      safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      keyboardInset: 0,
      host: expect.objectContaining({ id: expect.any(String) }),
      storage: expect.any(Object),
      storageOversize: [],
      ownsHostArea: false,
      colorScheme: 'dark'
    })
  })

  it('reports how many frames it moved, and moves none once both lanes are empty', () => {
    const pair = createFakeBridgePortPair()
    expect(pair.drainNow()).toBeGreaterThan(0)
    while (pair.drainNow() > 0) {}
    expect(pair.drainNow()).toBe(0)
  })

  it('carries a shell client that is not the fake, which is what the golden recorder needs', async () => {
    const record: string[] = []
    const client = plainShellClient(record)
    const pair = createBridgePortPair({ rpc: client })
    expect(pair.rpc).toBe(client)
    await pair.flush()
    void pair.client.sendRequest('worktree.list')
    await pair.flush()
    expect(record).toEqual(['worktree.list'])
  })
})
