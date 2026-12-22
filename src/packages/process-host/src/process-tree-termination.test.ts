import { EventEmitter } from 'node:events'
import { ChildProcess } from 'node:child_process'
import type * as ChildProcessModule from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }))

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcessModule>()
  return { ...original, spawn: spawnMock }
})

import { forceTerminateProcessTree, signalProcessTree } from './process-tree-termination'
import { setProcessTreeKillGate, type ProcessTreeKill } from './process-tree-kill-gate'

class StubbedChildProcess extends ChildProcess {
  override pid: number
  override exitCode: number | null = null
  override kill = vi.fn((_signal?: NodeJS.Signals | number) => true)

  constructor(pid: number) {
    super()
    this.pid = pid
  }
}

function mockProcess(pid: number): StubbedChildProcess {
  return new StubbedChildProcess(pid)
}

describe('forceTerminateProcessTree', () => {
  afterEach(() => {
    spawnMock.mockReset()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('stops waiting when a POSIX process group cannot become quiescent', async () => {
    vi.useFakeTimers()
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    spawnMock.mockImplementation(() => {
      const probe = mockProcess(5678)
      const stdout = new EventEmitter()
      Object.defineProperty(probe, 'stdout', { value: stdout })
      queueMicrotask(() => {
        stdout.emit('data', Buffer.from('1234 D\n'))
        probe.emit('close', 0)
      })
      return probe
    })

    const pending = forceTerminateProcessTree(mockProcess(1234))
    await vi.advanceTimersByTimeAsync(2_100)

    await expect(pending).resolves.toBe(false)
  })
})

describe('process-tree-kill breadcrumb seam', () => {
  const observed: ProcessTreeKill[] = []

  beforeEach(() => {
    observed.length = 0
    setProcessTreeKillGate((kill) => {
      observed.push(kill)
      return true
    })
  })

  afterEach(() => {
    setProcessTreeKillGate(null)
    spawnMock.mockReset()
    vi.restoreAllMocks()
  })

  it('reports the POSIX process group it signalled', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => true)

    await expect(signalProcessTree(mockProcess(1234), 'SIGKILL')).resolves.toBe(true)

    expect(observed).toEqual([
      { pid: 1234, site: 'run-process-tree', scope: 'posix-process-group' }
    ])
  })
})
