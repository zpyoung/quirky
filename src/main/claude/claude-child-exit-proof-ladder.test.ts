import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakePipedChild } from '../../shared/__fixtures__/fake-spawned-child'
import { PROVIDER_SUPERVISOR_MAX_STOP_MS } from '../provider-process/provider-process-supervisor'
import type { ClaudeChildTreeReaper } from './claude-agent-sdk-exit-proof'
import { createClaudeCodeProcessSpawn } from './claude-agent-sdk-process-spawn'
import { managedChild } from './claude-child-exit-proof-fixture'
import { proveClaudeChildExitWithReaper } from './claude-child-exit-proof-ladder'

function fakeTree(): ClaudeChildTreeReaper & { reap: ReturnType<typeof vi.fn> } {
  return {
    capture: vi.fn(async () => {}),
    refresh: vi.fn(async () => {}),
    reap: vi.fn(async () => 'exited' as const),
    treeVerdict: 'exited',
    forcedReapAttempted: false
  }
}

function rootStoppedBySigterm(stopMs: number) {
  const child = Object.assign(createFakePipedChild(), {
    pid: 4321,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn((signal?: NodeJS.Signals | number) => {
      if (signal === 'SIGTERM') {
        setTimeout(() => child.emit('exit', 0, 'SIGTERM'), stopMs)
      }
      return true
    })
  })
  const spawner = createClaudeCodeProcessSpawn(() => {
    return child
  }, 'linux')
  spawner.spawn({
    command: 'fixture-provider',
    args: [],
    env: {},
    signal: new AbortController().signal
  })
  const managed = spawner.managed
  if (!managed) {
    throw new Error('Fixture did not retain its managed child')
  }
  return { child, managed }
}

/** A root that leaves on stdin end when `leavesOnStdinEnd`, otherwise once killed (or, with
 *  `leavesOnKill` false, only when the test emits its exit). */
function fixtureRoot(leavesOnStdinEnd: boolean, leavesOnKill = true) {
  const child = Object.assign(createFakePipedChild(), {
    pid: 4321,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => {
      if (leavesOnKill) {
        child.emit('exit', null, 'SIGKILL')
      }
      return true
    })
  })
  if (leavesOnStdinEnd) {
    child.stdin.on('finish', () => child.emit('exit', 0, null))
  }
  return { child, managed: managedChild(child) }
}

afterEach(() => vi.useRealTimers())

describe('Claude child exit proof ladder', () => {
  it('stops a supervised child with SIGTERM and waits out the supervisor stop before forcing', async () => {
    vi.useFakeTimers()
    const root = rootStoppedBySigterm(PROVIDER_SUPERVISOR_MAX_STOP_MS - 500)
    const tree = fakeTree()
    expect(root.managed.rootVerdict).toBe('live')
    const proof = proveClaudeChildExitWithReaper({ managed: root.managed, tree }, () => tree)
    await vi.advanceTimersByTimeAsync(PROVIDER_SUPERVISOR_MAX_STOP_MS)
    await expect(proof).resolves.toBe(true)
    expect(root.child.stdin.writableEnded).toBe(true)
    expect(root.child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
    expect(root.managed.lastCloseResult).toEqual({ root: 'exited', tree: 'exited' })
    expect(tree.reap).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('still reaps a root that left on its own and keeps the tree verdict', async () => {
    const root = fixtureRoot(true)
    const tree = { ...fakeTree(), treeVerdict: 'unverifiable' as const }

    await expect(
      proveClaudeChildExitWithReaper({ managed: root.managed, tree }, () => tree)
    ).resolves.toBe(false)
    expect(tree.reap).toHaveBeenCalledOnce()
  })
})
