import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClientEvent } from '../../../../shared/runtime-client-events'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../core'
// Why: importing client-events directly trips its module-init cycle through ipc/ssh; the index resolves it.
import { ALL_RPC_METHODS } from './index'

const subscribeMethod = eraseRpcMethods(ALL_RPC_METHODS).find(
  (method) => method.name === 'runtime.clientEvents.subscribe'
)
if (!subscribeMethod || !isStreamingMethod(subscribeMethod)) {
  throw new Error('runtime.clientEvents.subscribe must be registered as a streaming method')
}

function makeRuntime() {
  const cleanups: (() => void)[] = []
  const onClientEvent = vi.fn(
    (
      _listener: (event: RuntimeClientEvent) => void,
      _options?: { consumesTerminalSideEffects?: boolean }
    ) =>
      () => {}
  )
  const runtime = {
    onClientEvent,
    registerSubscriptionCleanup: (_id: string, cleanup: () => void) => {
      cleanups.push(cleanup)
    }
  } as unknown as QuirkyRuntimeService
  return { runtime, onClientEvent, cleanups }
}

describe('runtime.clientEvents.subscribe', () => {
  it('registers mobile subscriptions as non-consumers of terminal side effects', async () => {
    const { runtime, onClientEvent, cleanups } = makeRuntime()

    const done = subscribeMethod.handler(
      subscribeMethod.params?.parse(undefined),
      { runtime, connectionId: 'conn-1', clientKind: 'mobile' } as RpcContext,
      () => {}
    )

    expect(onClientEvent).toHaveBeenCalledWith(expect.any(Function), {
      consumesTerminalSideEffects: false
    })
    cleanups.forEach((cleanup) => cleanup())
    await done
  })

  it('keeps non-mobile subscriptions consuming terminal side effects', async () => {
    const { runtime, onClientEvent, cleanups } = makeRuntime()

    const done = subscribeMethod.handler(
      subscribeMethod.params?.parse(undefined),
      { runtime, connectionId: 'conn-1' } as RpcContext,
      () => {}
    )

    expect(onClientEvent).toHaveBeenCalledWith(expect.any(Function), {
      consumesTerminalSideEffects: true
    })
    cleanups.forEach((cleanup) => cleanup())
    await done
  })

  it.each(['runtime', 'mobile'] as const)(
    'sends the scoped preference invalidation only to the existing desktop stream (%s)',
    async (clientKind) => {
      const { runtime, onClientEvent, cleanups } = makeRuntime()
      const emit = vi.fn()
      const done = subscribeMethod.handler(
        subscribeMethod.params?.parse(undefined),
        { runtime, connectionId: 'scratch', clientKind } as RpcContext,
        emit
      )
      try {
        onClientEvent.mock.calls[0]?.[0]({ type: 'hostOwnedSettingsChanged' })
        onClientEvent.mock.calls[0]?.[0]({ type: 'workspaceViewChanged' })
        expect(emit.mock.calls.slice(1)).toEqual([
          ...(clientKind === 'runtime' ? [[{ type: 'hostOwnedSettingsChanged' }]] : []),
          [{ type: 'workspaceViewChanged' }]
        ])
      } finally {
        cleanups.forEach((cleanup) => cleanup())
        await done
      }
    }
  )
})
