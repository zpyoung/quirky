import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import type { ForceReconnect, RpcClientContextValue } from './rpc-client-context-contract'

const page = vi.hoisted(() => ({ read: (): RpcClientContextValue | null => null }))

// The page bundle resolves `./client-context` to its `.web` sibling. Forwarded lazily rather than
// re-exported, because the sibling imports these hooks back and an awaited mock of it deadlocks.
vi.mock('./client-context', () => ({ useRpcClientContext: () => page.read() }))

import { RpcClientProvider, useRpcClientContext } from './client-context.web'
import { useForceReconnect } from './host-client-hooks'
import { openShellPage, shellInit } from './page-shell-channel.test-fixture'

page.read = useRpcClientContext

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'quirkyBridge')
})

describe('useForceReconnect on the page', () => {
  it('answers null through the real hook, which is what every Retry reads', () => {
    const { client } = openShellPage(shellInit('reconnecting', 4))
    const read: { value: ForceReconnect | undefined } = { value: undefined }
    function Probe(): null {
      read.value = useForceReconnect()
      return null
    }
    mountTree(
      <RpcClientProvider client={client}>
        <Probe />
      </RpcClientProvider>
    )
    expect(read.value).toBeNull()
  })
})
