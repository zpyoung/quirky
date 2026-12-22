import { describe, expect, it } from 'vitest'
import { rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'

import { readMobileWebShellReachability } from './mobile-web-shell-reachability'

const CLIENT: RpcClient = rpcTestClient([])

function reachability(state: ConnectionState, client: RpcClient | null = CLIENT): string {
  return readMobileWebShellReachability(state, client)
}

describe('readMobileWebShellReachability', () => {
  it('is connected only with a live client on a connected socket', () => {
    expect(reachability('connected')).toBe('connected')
    expect(reachability('connected', null)).toBe('connecting')
  })

  it('waits through the first dial', () => {
    expect(reachability('connecting')).toBe('connecting')
    expect(reachability('handshaking')).toBe('connecting')
  })

  // A stopped desktop never settles on `disconnected`: the client cycles through retries forever.
  it('treats a scheduled retry as an unreachable host, not as a dial in progress', () => {
    expect(reachability('reconnecting')).toBe('unreachable')
  })

  it('treats a settled non-connection as unreachable', () => {
    expect(reachability('disconnected')).toBe('unreachable')
    expect(reachability('auth-failed')).toBe('unreachable')
  })
})
