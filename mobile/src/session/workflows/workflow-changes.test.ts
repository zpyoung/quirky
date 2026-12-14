import { expect, it, vi } from 'vitest'
import type { RpcClient, RpcStreamListener } from '../../transport/rpc-client'
import { watchWorkflows } from './workflow-changes'

it('shares one catalog stream across chats and ignores late data from the previous pairing', () => {
  const release = vi.fn()
  const subscribe = vi.fn(
    (_method: string, _params: unknown, _received: RpcStreamListener) => release
  )
  const onStateChange = vi.fn<RpcClient['onStateChange']>(() => () => {})
  const client = { subscribe, onStateChange, getState: () => 'connected' as const }
  const first = vi.fn()
  const second = vi.fn()
  const leave = watchWorkflows(client, first)
  const close = watchWorkflows(client, second)
  expect(subscribe).toHaveBeenCalledOnce()
  const changed = subscribe.mock.calls[0]![2]
  changed({ type: 'ready' })
  leave()
  const state = onStateChange.mock.calls[0]![0]
  state('disconnected')
  expect(release).toHaveBeenCalledOnce()
  state('connected')
  state('connected')
  expect(subscribe).toHaveBeenCalledTimes(2)
  changed({ type: 'changed' })
  expect(second.mock.calls).toEqual([[true], [false]])
  subscribe.mock.calls[1]![2]({ type: 'ready' })
  expect(second.mock.calls).toEqual([[true], [false], [true]])
  expect(first).toHaveBeenCalledOnce()
  close()
  const remount = watchWorkflows(client, first)
  expect(subscribe).toHaveBeenCalledTimes(2)
  expect(onStateChange).toHaveBeenCalledOnce()
  remount()
})
