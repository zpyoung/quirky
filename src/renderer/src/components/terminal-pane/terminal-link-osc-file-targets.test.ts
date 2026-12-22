import { describe, expect, it, vi } from 'vitest'
import { handleOscLink } from './terminal-osc-link-routing'
import { createTerminalLinkTestDoubles } from './terminal-link-handlers-test-fixtures'
import {
  flushAsyncWork,
  flushDoubleRaf,
  installTerminalLinkTestEnvironment,
  setPlatform
} from './terminal-link-handlers-test-harness'

const doubles = createTerminalLinkTestDoubles()
const { storeState, deps, openFileMock, openFilePathMock, setPendingEditorRevealMock, statMock } =
  doubles

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => storeState
  }
}))

vi.mock('@/lib/language-detect', () => ({
  detectLanguage: (filePath: string) => (filePath.endsWith('.md') ? 'markdown' : 'plaintext')
}))

vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorkspace: vi.fn(),
  activateAndRevealWorktree: vi.fn()
}))

vi.mock('@/lib/connection-context', () => ({
  getConnectionId: vi.fn(() => null)
}))

installTerminalLinkTestEnvironment(doubles)

describe('handleOscLink', () => {
  it('ignores local file URL links without the platform modifier on desktop', async () => {
    setPlatform('Linux')

    expect(handleOscLink('file:///tmp/test.txt', { metaKey: false, ctrlKey: false }, deps)).toBe(
      false
    )

    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(openFileMock).not.toHaveBeenCalled()
    expect(openFilePathMock).not.toHaveBeenCalled()
  })

  it('opens local file URL links in Quirky with the platform modifier on desktop', async () => {
    setPlatform('Linux')

    expect(handleOscLink('file:///tmp/test.txt', { metaKey: false, ctrlKey: true }, deps)).toBe(
      true
    )

    // openDetectedFilePath is async (fire-and-forget), so flush the microtask queue
    // before asserting on positive behavior.
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(statMock).toHaveBeenCalledWith(expect.objectContaining({ filePath: '/tmp/test.txt' }))
    expect(openFileMock).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/tmp/test.txt' }),
      { forceContentReload: true }
    )
    expect(openFilePathMock).not.toHaveBeenCalled()
  })

  it('rejects hosted file URL links', async () => {
    setPlatform('Linux')

    handleOscLink(
      'file://server/share/repo/test.txt',
      { metaKey: false, ctrlKey: true },
      {
        ...deps,
        worktreePath: '/home/user/repo'
      }
    )
    await flushAsyncWork()

    expect(openFileMock).not.toHaveBeenCalled()
  })

  it('opens #L file URL links in Quirky and preserves anchors', async () => {
    setPlatform('Macintosh')

    handleOscLink('file:///tmp/test.txt#L42', { metaKey: true, ctrlKey: false }, deps)
    await flushAsyncWork()
    await flushDoubleRaf()

    expect(statMock).toHaveBeenCalledWith(expect.objectContaining({ filePath: '/tmp/test.txt' }))
    expect(openFilePathMock).not.toHaveBeenCalled()
    expect(openFileMock).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/tmp/test.txt' }),
      { forceContentReload: true }
    )
    expect(setPendingEditorRevealMock).toHaveBeenNthCalledWith(1, null)
    expect(setPendingEditorRevealMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        filePath: '/tmp/test.txt',
        fileId: '/tmp/test.txt',
        line: 42,
        column: 1,
        matchLength: 0
      })
    )
  })

  it('opens file URL links with the system default app for shift+cmd/ctrl-click', async () => {
    setPlatform('Macintosh')

    handleOscLink(
      'file:///tmp/test.txt#L42',
      { metaKey: true, ctrlKey: false, shiftKey: true },
      deps
    )
    await flushAsyncWork()

    expect(statMock).toHaveBeenCalledWith(expect.objectContaining({ filePath: '/tmp/test.txt' }))
    expect(openFilePathMock).toHaveBeenCalledWith('/tmp/test.txt', 'local', {
      line: 42,
      column: undefined
    })
    expect(openFileMock).not.toHaveBeenCalled()
    expect(setPendingEditorRevealMock).not.toHaveBeenCalled()
  })

  it('preserves trailing line and column suffixes when shift+cmd/ctrl-click native open falls back', async () => {
    setPlatform('Macintosh')
    openFilePathMock.mockResolvedValueOnce(false)

    handleOscLink(
      'file:///tmp/test.txt:42:7',
      { metaKey: true, ctrlKey: false, shiftKey: true },
      deps
    )
    await flushAsyncWork()
    await flushDoubleRaf()

    expect(statMock).toHaveBeenCalledWith(expect.objectContaining({ filePath: '/tmp/test.txt' }))
    expect(openFileMock).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/tmp/test.txt' }),
      { forceContentReload: true }
    )
    expect(setPendingEditorRevealMock).toHaveBeenNthCalledWith(1, null)
    expect(setPendingEditorRevealMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        filePath: '/tmp/test.txt',
        fileId: '/tmp/test.txt',
        line: 42,
        column: 7,
        matchLength: 0
      })
    )
  })

  it('opens relative OSC file links against the terminal cwd', async () => {
    setPlatform('Macintosh')

    handleOscLink(
      'docs/README.md',
      { metaKey: true, ctrlKey: false },
      {
        ...deps,
        startupCwd: '/tmp/project'
      }
    )

    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(statMock).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/tmp/project/docs/README.md' })
    )
    expect(openFileMock).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/tmp/project/docs/README.md',
        relativePath: 'project/docs/README.md'
      }),
      { forceContentReload: true }
    )
    expect(openFilePathMock).not.toHaveBeenCalled()
  })

  it('opens tilde OSC file links against explicit terminal home when cwd is outside home', async () => {
    setPlatform('Macintosh')

    handleOscLink(
      '~/file.ts',
      { metaKey: true, ctrlKey: false },
      {
        ...deps,
        startupCwd: '/workspace/project',
        terminalHomePath: '/home/alice'
      }
    )

    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(statMock).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/home/alice/file.ts' })
    )
    expect(openFileMock).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/home/alice/file.ts'
      }),
      { forceContentReload: true }
    )
    expect(openFilePathMock).not.toHaveBeenCalled()
  })
})
