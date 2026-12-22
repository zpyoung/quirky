import { beforeEach, describe, expect, it, vi } from 'vitest'

const callMock = vi.fn()

vi.mock('../runtime-client', () => {
  class RuntimeClient {
    readonly isRemote = false
    call = callMock
    getCliStatus = vi.fn()
    openQuirky = vi.fn()
  }

  class RuntimeClientError extends Error {
    readonly code: string

    constructor(code: string, message: string) {
      super(message)
      this.code = code
    }
  }

  class RuntimeRpcFailureError extends RuntimeClientError {
    readonly response: unknown

    constructor(response: unknown) {
      super('runtime_error', 'runtime_error')
      this.response = response
    }
  }

  return { RuntimeClient, RuntimeClientError, RuntimeRpcFailureError }
})

import { main } from '../index'
import { buildWorktree, okFixture, queueFixtures, worktreeListFixture } from '../test-fixtures'

describe('absolute file CLI paths', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    callMock.mockReset()
    process.exitCode = undefined
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  function expectOutsideWorktreeError(): void {
    expect(process.exitCode).toBe(2)
    expect(console.error).toHaveBeenCalledWith(
      'The file is outside the selected worktree. Pass --worktree <selector> for the workspace that contains it.'
    )
    expect(callMock.mock.calls.map(([method]) => method)).not.toContain('files.open')
  }

  it('reproduces the issue positional command without invalid_relative_path', async () => {
    const issuePath = '/root/quirky/workspaces/xxx/xxx/xxx.ts'
    callMock.mockImplementation(async (method: string, params: { relativePath?: string }) => {
      if (method === 'worktree.list') {
        return worktreeListFixture([buildWorktree('/root/quirky/workspaces/xxx', 'feature')])
      }
      if (method === 'worktree.show') {
        return okFixture('req_show', {
          worktree: buildWorktree('/root/quirky/workspaces/xxx', 'feature')
        })
      }
      if (method === 'files.open' && params.relativePath?.startsWith('/')) {
        throw new Error('invalid_relative_path')
      }
      return okFixture('req_open', {
        worktree: 'wt-1',
        relativePath: params.relativePath,
        kind: 'text',
        opened: true
      })
    })

    await main(['file', 'open', issuePath], '/root/quirky/workspaces/xxx')

    expect(process.exitCode).toBeUndefined()
    expect(callMock).toHaveBeenNthCalledWith(1, 'worktree.list', { limit: 10_000 })
    expect(callMock).toHaveBeenNthCalledWith(2, 'worktree.show', {
      worktree: 'id:repo::/root/quirky/workspaces/xxx'
    })
    expect(callMock).toHaveBeenNthCalledWith(3, 'files.open', {
      worktree: 'id:repo::/root/quirky/workspaces/xxx',
      relativePath: 'xxx/xxx.ts',
      navigation: 'caller'
    })
  })

  it.each([
    ['a sibling directory that merely shares the root prefix', '/tmp/repo-2/xxx.ts'],
    ['a path whose case does not match the root', '/tmp/Repo/xxx.ts']
  ])('does not relativize %s', async (_label, path) => {
    queueFixtures(
      callMock,
      okFixture('req_show', { worktree: buildWorktree('/tmp/repo', 'feature') })
    )

    await main(['file', 'open', '--path', path, '--worktree', 'id:wt-1'], '/tmp')

    expectOutsideWorktreeError()
  })

  it('relativizes absolute file diff paths', async () => {
    queueFixtures(
      callMock,
      okFixture('req_show', { worktree: buildWorktree('/tmp/repo', 'feature') }),
      okFixture('req_diff', {
        worktree: 'wt-1',
        relativePath: 'src/App.tsx',
        kind: 'text',
        opened: true
      })
    )

    await main(
      ['file', 'diff', '--path', '/tmp/repo/src/App.tsx', '--worktree', 'id:wt-1', '--staged'],
      '/tmp'
    )

    expect(callMock).toHaveBeenNthCalledWith(1, 'worktree.show', { worktree: 'id:wt-1' })
    expect(callMock).toHaveBeenNthCalledWith(2, 'files.openDiff', {
      worktree: 'id:wt-1',
      relativePath: 'src/App.tsx',
      staged: true,
      navigation: 'caller'
    })
  })

  it('keeps relative paths on the single-rpc path', async () => {
    queueFixtures(
      callMock,
      okFixture('req_open', {
        worktree: 'wt-1',
        relativePath: 'src/App.tsx',
        kind: 'text',
        opened: true
      })
    )

    await main(['file', 'open', '--path', 'src/App.tsx', '--worktree', 'id:wt-1'], '/tmp')

    expect(callMock).toHaveBeenCalledTimes(1)
    expect(callMock).toHaveBeenCalledWith('files.open', {
      worktree: 'id:wt-1',
      relativePath: 'src/App.tsx',
      navigation: 'caller'
    })
  })

  it('names --worktree for an absolute path outside the inferred worktree', async () => {
    queueFixtures(
      callMock,
      worktreeListFixture([buildWorktree('/tmp/repo', 'feature')]),
      okFixture('req_show', { worktree: buildWorktree('/tmp/repo', 'feature') })
    )

    await main(['file', 'open', '/tmp/elsewhere/App.tsx', '--focus'], '/tmp/repo')

    expectOutsideWorktreeError()
    expect(callMock).toHaveBeenCalledTimes(2)
  })

  it('rejects the worktree root as a file-open target', async () => {
    queueFixtures(
      callMock,
      okFixture('req_show', { worktree: buildWorktree('/tmp/repo', 'feature') })
    )

    await main(['file', 'open', '--path', '/tmp/repo', '--worktree', 'id:wt-1'], '/tmp')

    expect(process.exitCode).toBe(2)
    expect(console.error).toHaveBeenCalledWith(
      'The selected worktree root is a directory, not a file-open target.'
    )
    expect(callMock).toHaveBeenCalledTimes(1)
  })
})
