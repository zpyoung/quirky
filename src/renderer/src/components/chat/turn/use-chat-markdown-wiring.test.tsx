// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMarkdownAssets } from '../markdown'

type WiringContext = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId: string | null
}

const mocks = vi.hoisted(() => ({
  openDetectedFilePath: vi.fn(),
  showFileLinkUnresolvedToast: vi.fn(),
  resolveUniqueBareWorkspaceFiles: vi.fn(
    async (_scope: unknown, _names: readonly string[]) => new Map()
  ),
  existingPaths: new Set(),
  currentContext: null as WiringContext | null
}))

vi.mock('@/components/terminal-pane/terminal-file-open-routing', () => ({
  openDetectedFilePath: (...args: unknown[]) => mocks.openDetectedFilePath(...args)
}))
vi.mock('@/components/terminal-pane/terminal-file-link-target', () => ({
  resolveFileLinkTarget: (
    parsed: { pathText: string; line: number | null; column: number | null },
    host: { cwd: string | null }
  ) => ({
    absolutePath: `${host.cwd ?? ''}/${parsed.pathText}`,
    line: parsed.line,
    column: parsed.column
  }),
  mayCheckFileLinkTargetUnprompted: () => true,
  fileLinkTargetExists: async (target: { absolutePath: string }) =>
    mocks.existingPaths.has(target.absolutePath)
}))
vi.mock('@/components/terminal-pane/terminal-path-existence-batch', () => ({
  createTerminalPathExistenceBatch: () => async () => true
}))
vi.mock('@/store', () => ({
  useAppStore: Object.assign(() => null, { getState: () => ({}) })
}))
vi.mock('../../native-chat/native-chat-chip-targets', () => ({
  createNativeChatChipAssets: () => ({
    resolveChips: async () => ({}),
    openChip: () => {}
  }),
  resolveUniqueBareWorkspaceFiles: (scope: unknown, names: readonly string[]) =>
    mocks.resolveUniqueBareWorkspaceFiles(scope, names)
}))
vi.mock('../../native-chat/native-chat-file-link', () => ({
  resolveNativeChatFileLink: (href: string) => {
    const match = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(href)
    const path = match?.[1] ?? ''
    if (!path.startsWith('/')) {
      return null
    }
    return {
      absolutePath: path,
      line: match?.[2] === undefined ? null : Number(match[2]),
      column: match?.[3] === undefined ? null : Number(match[3])
    }
  }
}))
vi.mock('../../native-chat/native-chat-file-link-toasts', () => ({
  showFileLinkUnresolvedToast: (...args: unknown[]) => mocks.showFileLinkUnresolvedToast(...args)
}))
vi.mock('../../native-chat/native-chat-link-target-actions', () => ({
  nativeChatFileOpenDeps: () => ({}),
  resolveNativeChatHttpLinkRouting: () => ({})
}))
vi.mock('../../native-chat/native-chat-web-link-actions', () => ({
  openNativeChatWebLink: () => {}
}))
vi.mock('../../native-chat/use-native-chat-file-link-context', () => ({
  useNativeChatFileLinkContext: () => mocks.currentContext
}))

import { useChatMarkdownWiring } from './use-chat-markdown-wiring'

const repoContext: WiringContext = {
  worktreeId: 'wt-1',
  worktreePath: '/repo',
  runtimeEnvironmentId: null
}
const otherContext: WiringContext = {
  worktreeId: 'wt-2',
  worktreePath: '/repo2',
  runtimeEnvironmentId: null
}

function requireAssets(assets: ChatMarkdownAssets | undefined): ChatMarkdownAssets {
  if (!assets) {
    throw new Error('chat markdown wiring produced no assets')
  }
  return assets
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.existingPaths.clear()
  mocks.currentContext = repoContext
  mocks.resolveUniqueBareWorkspaceFiles.mockResolvedValue(new Map())
})

afterEach(cleanup)

describe('useChatMarkdownWiring bare filename chips', () => {
  it('resolves a verified unique bare filename with its line and column', async () => {
    mocks.existingPaths.add('/repo/docs/quirk/specs/x/logic.md')
    mocks.resolveUniqueBareWorkspaceFiles.mockResolvedValue(
      new Map([['logic.md', 'docs/quirk/specs/x/logic.md']])
    )
    const { result } = renderHook(() => useChatMarkdownWiring('tab-1'))
    const assets = requireAssets(result.current.assets)

    await expect(assets.resolveFiles(['logic.md:12:3'])).resolves.toEqual({
      'logic.md:12:3': { line: 12 }
    })
    expect(mocks.resolveUniqueBareWorkspaceFiles).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'wt-1', worktreePath: '/repo' }),
      ['logic.md']
    )

    assets.openFile('logic.md', 12, 3)
    expect(mocks.openDetectedFilePath).toHaveBeenCalledWith(
      '/repo/docs/quirk/specs/x/logic.md',
      12,
      3,
      expect.anything()
    )
    expect(mocks.showFileLinkUnresolvedToast).not.toHaveBeenCalled()
  })

  it('keeps a duplicate bare filename as text and never opens a cwd guess for it', async () => {
    mocks.resolveUniqueBareWorkspaceFiles.mockResolvedValue(new Map([['logic.md', null]]))
    const { result } = renderHook(() => useChatMarkdownWiring('tab-1'))
    const assets = requireAssets(result.current.assets)

    await expect(assets.resolveFiles(['logic.md:12:3'])).resolves.toEqual({
      'logic.md:12:3': null
    })

    assets.openFile('logic.md', 12, 3)
    expect(mocks.showFileLinkUnresolvedToast).toHaveBeenCalledWith('logic.md')
    expect(mocks.openDetectedFilePath).not.toHaveBeenCalled()
  })

  it('settles a searched bare filename as text when its canonical path cannot be verified', async () => {
    mocks.resolveUniqueBareWorkspaceFiles.mockResolvedValue(
      new Map([['logic.md', 'docs/logic.md']])
    )
    const { result } = renderHook(() => useChatMarkdownWiring('tab-1'))
    const assets = requireAssets(result.current.assets)

    await expect(assets.resolveFiles(['logic.md'])).resolves.toEqual({ 'logic.md': null })

    assets.openFile('logic.md')
    expect(mocks.showFileLinkUnresolvedToast).toHaveBeenCalledWith('logic.md')
    expect(mocks.openDetectedFilePath).not.toHaveBeenCalled()
  })

  it('does not carry a resolved bare filename into a switched worktree', async () => {
    mocks.existingPaths.add('/repo/docs/logic.md')
    mocks.resolveUniqueBareWorkspaceFiles.mockResolvedValue(
      new Map([['logic.md', 'docs/logic.md']])
    )
    const { result, rerender } = renderHook(() => useChatMarkdownWiring('tab-1'))
    const firstAssets = requireAssets(result.current.assets)
    await expect(firstAssets.resolveFiles(['logic.md:12:3'])).resolves.toEqual({
      'logic.md:12:3': { line: 12 }
    })
    firstAssets.openFile('logic.md', 12, 3)
    expect(mocks.openDetectedFilePath).toHaveBeenCalledWith(
      '/repo/docs/logic.md',
      12,
      3,
      expect.anything()
    )
    mocks.openDetectedFilePath.mockClear()
    mocks.showFileLinkUnresolvedToast.mockClear()

    mocks.currentContext = otherContext
    rerender()
    const secondAssets = requireAssets(result.current.assets)
    expect(secondAssets).not.toBe(firstAssets)

    secondAssets.openFile('logic.md', 12, 3)
    expect(mocks.showFileLinkUnresolvedToast).toHaveBeenCalledWith('logic.md')
    expect(mocks.openDetectedFilePath).not.toHaveBeenCalled()

    mocks.existingPaths.add('/repo2/specs/logic.md')
    mocks.resolveUniqueBareWorkspaceFiles.mockResolvedValue(
      new Map([['logic.md', 'specs/logic.md']])
    )
    await expect(secondAssets.resolveFiles(['logic.md:12:3'])).resolves.toEqual({
      'logic.md:12:3': { line: 12 }
    })
    expect(mocks.resolveUniqueBareWorkspaceFiles).toHaveBeenLastCalledWith(
      expect.objectContaining({ worktreeId: 'wt-2', worktreePath: '/repo2' }),
      ['logic.md']
    )

    secondAssets.openFile('logic.md', 12, 3)
    expect(mocks.openDetectedFilePath).toHaveBeenCalledWith(
      '/repo2/specs/logic.md',
      12,
      3,
      expect.anything()
    )
  })
})
