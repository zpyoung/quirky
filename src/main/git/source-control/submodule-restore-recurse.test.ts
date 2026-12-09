import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitStatusEntry } from '../../../shared/git-status-types'

const { gitExecFileAsyncMock } = vi.hoisted(() => ({
  gitExecFileAsyncMock: vi.fn()
}))

vi.mock('../runner', () => ({
  gitExecFileAsync: gitExecFileAsyncMock
}))

import { markRecursiveSubmoduleRestores } from './submodule-restore-recurse'

function gitlink(path: string, commitChanged: boolean): GitStatusEntry {
  return {
    path,
    status: 'modified',
    area: 'unstaged',
    submodule: { commitChanged, trackedChanges: !commitChanged, untrackedChanges: false }
  }
}

describe('markRecursiveSubmoduleRestores', () => {
  beforeEach(() => {
    gitExecFileAsyncMock.mockReset()
    gitExecFileAsyncMock.mockResolvedValue({ stdout: 'true\n', stderr: '' })
  })

  it('keeps a moved gitlink undiscardable so restore cannot detach the submodule checkout', async () => {
    const result = await markRecursiveSubmoduleRestores('/repo', [
      gitlink('dirty-content', false),
      gitlink('moved-pointer', true)
    ])

    expect(result.map((entry) => entry.submodule?.restoreRecurses)).toEqual([true, undefined])
  })

  it('skips the config read when only moved gitlinks are present', async () => {
    const entries = [gitlink('moved-pointer', true)]

    expect(await markRecursiveSubmoduleRestores('/repo', entries)).toBe(entries)
    expect(gitExecFileAsyncMock).not.toHaveBeenCalled()
  })
})
