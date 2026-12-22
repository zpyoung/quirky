import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { startRuntimeCapabilityProbe } from './runtime-capability-probe'
import { LogicalClientCutoverError } from './stable-logical-rpc-client'
import type { RpcResponse } from './types'
import { deferredPromise } from '../test-support/deferred-promise'

const ok = (capabilities: unknown) => rpcOk({ capabilities })

/** Answers each attempt with the next outcome, repeating the last; an Error rejects. */
function startProbe(outcomes: (RpcResponse | Error)[]) {
  let calls = 0
  const client = rpcTestClient(() => {
    const outcome = outcomes[Math.min(calls, outcomes.length - 1)]!
    calls += 1
    return outcome instanceof Error ? Promise.reject(outcome) : outcome
  })
  const seen: (readonly string[])[] = []
  const cancel = startRuntimeCapabilityProbe(client, (capabilities) => seen.push(capabilities))
  return { seen, cancel, calls: () => calls }
}

// Drains every pending promise job without reaching the first retry delay.
const flushMicrotasks = () => vi.advanceTimersByTimeAsync(0)

describe('startRuntimeCapabilityProbe', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it.each([
    ['delivers capabilities on first success', ok(['a.v1']), ['a.v1']],
    ['treats malformed capabilities as unsupported', ok('a.v1'), []],
    ['rejects capability arrays containing non-string values', ok(['a.v1', 42]), []],
    ['treats a malformed status result as unsupported', rpcOk(null), []]
  ])('%s', async (_name, response, capabilities) => {
    const { seen, cancel, calls } = startProbe([response])
    await flushMicrotasks()
    expect(seen).toEqual([capabilities])
    expect(calls()).toBe(1)
    cancel()
  })

  it('retries promptly after a logical-client cutover rejection', async () => {
    const { seen, cancel, calls } = startProbe([new LogicalClientCutoverError(), ok(['a.v1'])])
    await flushMicrotasks()
    expect(seen).toEqual([])
    await vi.advanceTimersByTimeAsync(250)
    expect(seen).toEqual([['a.v1']])
    expect(calls()).toBe(2)
    cancel()
  })

  it('backs off on other failures and eventually recovers', async () => {
    const timeout = new Error('Request timed out: status.get')
    const { seen, cancel, calls } = startProbe([timeout, timeout, ok(['a.v1'])])
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(seen).toEqual([['a.v1']])
    expect(calls()).toBe(3)
    cancel()
  })

  it('retries an ok:false response instead of settling', async () => {
    const { seen, cancel } = startProbe([rpcFail('nope', 'internal'), ok(['a.v1'])])
    await flushMicrotasks()
    expect(seen).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen).toEqual([['a.v1']])
    cancel()
  })

  it('caps the failure backoff', async () => {
    const failures = Array.from({ length: 10 }, () => new Error('timeout'))
    const { seen, cancel, calls } = startProbe([...failures, ok(['a.v1'])])
    await flushMicrotasks()
    // 1s+2s+4s+8s then 15s cap; ten failures fit well inside 8 capped waits.
    await vi.advanceTimersByTimeAsync(15_000 * 10)
    expect(seen).toEqual([['a.v1']])
    expect(calls()).toBe(11)
    cancel()
  })

  it('stops retrying and dropping results once cancelled', async () => {
    const { seen, cancel, calls } = startProbe([new Error('timeout'), ok(['a.v1'])])
    await flushMicrotasks()
    cancel()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(seen).toEqual([])
    expect(calls()).toBe(1)
  })

  it('ignores a success that resolves after cancellation', async () => {
    const reply = deferredPromise<RpcResponse>()
    const seen: (readonly string[])[] = []
    const cancel = startRuntimeCapabilityProbe(
      rpcTestClient(() => reply.promise),
      (capabilities) => seen.push(capabilities)
    )
    cancel()
    reply.resolve(ok(['a.v1']))
    await flushMicrotasks()
    expect(seen).toEqual([])
  })
})
