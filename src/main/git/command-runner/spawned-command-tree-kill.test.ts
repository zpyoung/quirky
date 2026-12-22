import { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { killSpawnedCommandTree } from './spawned-command-tree-kill'

describe('Git command tree termination', () => {
  it('terminates the child through its handle', async () => {
    const child = new ChildProcess()
    const kill = vi.spyOn(child, 'kill').mockReturnValue(true)

    await killSpawnedCommandTree(child)

    expect(kill).toHaveBeenCalledOnce()
  })
})
