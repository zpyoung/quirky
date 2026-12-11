import { once } from 'node:events'
import { mkdtemp, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { setProcessTreeKillGate, type ProcessTreeKill } from '../../process-tree-kill-gate'
import {
  childProcessHasExited,
  forceTerminateProcessTree,
  signalProcessTree
} from '../../process-tree-termination'
import { spawnProcess } from '../../run-process'

test('recognizes a failed launch and treats the child without a PID as already stopped', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tree-termination-'))
  try {
    const child = spawnProcess({ program: join(directory, 'missing-program'), stdio: 'ignore' })
    const failure = once(child, 'error')

    expect(childProcessHasExited(child)).toBe(false)
    const [error] = await failure
    expect(error).toHaveProperty('code', 'ENOENT')
    expect(childProcessHasExited(child)).toBe(true)

    const requests: ProcessTreeKill[] = []
    setProcessTreeKillGate((request) => {
      requests.push(request)
      return false
    })
    try {
      await expect(signalProcessTree(child)).resolves.toBe(true)
      await expect(forceTerminateProcessTree(child)).resolves.toBe(true)
      expect(requests).toEqual([])
    } finally {
      setProcessTreeKillGate(null)
    }
  } finally {
    await rmdir(directory)
  }
})
