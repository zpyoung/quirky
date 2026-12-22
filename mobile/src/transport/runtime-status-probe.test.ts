import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { startRuntimeStatusProbe } from './runtime-status-probe'
import { LogicalClientCutoverError } from './stable-logical-rpc-client'
import type { HostStatusReply } from './host-status-reply-schema'
import type { RpcResponse } from './types'

/** Answers each attempt with the next outcome, repeating the last; an Error rejects. */
function startProbe(outcomes: (RpcResponse | Error)[], onFailure?: () => void) {
  let calls = 0
  const client = rpcTestClient(() => {
    const outcome = outcomes[Math.min(calls, outcomes.length - 1)]!
    calls += 1
    return outcome instanceof Error ? Promise.reject(outcome) : outcome
  })
  const seen: (HostStatusReply | null)[] = []
  const cancel = startRuntimeStatusProbe(client, (status) => seen.push(status), onFailure)
  return { seen, cancel, calls: () => calls }
}

// Drains every pending promise job without reaching the first retry delay.
const flushMicrotasks = () => vi.advanceTimersByTimeAsync(0)

describe('startRuntimeStatusProbe', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('delivers the parsed status once and stops', async () => {
    const { seen, cancel, calls } = startProbe([
      rpcOk({ machineName: 'm4airs-Air', hostPlatform: 'darwin', capabilities: ['a.v1'] })
    ])
    await flushMicrotasks()
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ machineName: 'm4airs-Air', hostPlatform: 'darwin' })
    expect(calls()).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls()).toBe(1)
    cancel()
  })

  it('delivers null for an answer this build cannot decode, without retrying', async () => {
    const { seen, cancel, calls } = startProbe([rpcOk(null)])
    await flushMicrotasks()
    expect(seen).toEqual([null])
    expect(calls()).toBe(1)
    cancel()
  })

  it('retries a refusal and a cutover rejection until a status lands', async () => {
    const { seen, cancel, calls } = startProbe([
      rpcFail('no', 'unavailable'),
      new LogicalClientCutoverError(),
      rpcOk({ machineName: 'Studio' })
    ])
    await flushMicrotasks()
    expect(seen).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(250)
    await flushMicrotasks()
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ machineName: 'Studio' })
    expect(calls()).toBe(3)
    cancel()
  })

  it('reports each failed attempt once its retry is scheduled, and never an answer', async () => {
    let failed = 0
    const { seen, cancel } = startProbe(
      [new Error('request timed out'), new LogicalClientCutoverError(), rpcOk(null)],
      () => {
        failed += 1
      }
    )
    await flushMicrotasks()
    expect(failed).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await flushMicrotasks()
    expect(failed).toBe(2)
    await vi.advanceTimersByTimeAsync(250)
    await flushMicrotasks()
    expect(seen).toEqual([null])
    expect(failed).toBe(2)
    cancel()
  })
})
