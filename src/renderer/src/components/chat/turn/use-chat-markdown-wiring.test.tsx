// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { context, lookup, openDetectedFilePath, fileExists } = vi.hoisted(() => ({
  context: { current: null as unknown },
  lookup: vi.fn(),
  openDetectedFilePath: vi.fn(),
  fileExists: vi.fn()
}))

vi.mock('@/store', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('@/components/terminal-pane/terminal-file-open-routing', () => ({ openDetectedFilePath }))
vi.mock('@/components/terminal-pane/terminal-file-link-target', () => ({
  fileLinkTargetExists: fileExists,
  mayCheckFileLinkTargetUnprompted: () => true,
  resolveFileLinkTarget: () => ({})
}))
vi.mock('@/components/terminal-pane/terminal-path-existence-batch', () => ({
  createTerminalPathExistenceBatch: () => ({})
}))
vi.mock('../../native-chat/use-native-chat-file-link-context', () => ({
  useNativeChatFileLinkContext: () => context.current
}))
vi.mock('../../native-chat/native-chat-file-link-toasts', () => ({
  showFileLinkUnresolvedToast: vi.fn()
}))
vi.mock('../../native-chat/native-chat-link-target-actions', () => ({
  nativeChatFileOpenDeps: () => ({}),
  resolveNativeChatHttpLinkRouting: vi.fn()
}))
vi.mock('../../native-chat/native-chat-web-link-actions', () => ({
  openNativeChatWebLink: vi.fn()
}))
vi.mock('./chat-workspace-filename-lookup', () => ({ findUniqueWorkspaceFileByName: lookup }))

import { useChatMarkdownWiring } from './use-chat-markdown-wiring'

beforeEach(() => {
  vi.resetAllMocks()
  context.current = { worktreeId: 'wt', worktreePath: '/ws', runtimeEnvironmentId: null }
  fileExists.mockResolvedValue(false)
})

function assets() {
  const { assets: resolved } = renderHook(() => useChatMarkdownWiring('tab')).result.current
  if (!resolved) {
    throw new Error('expected assets for a chat with an owned workspace')
  }
  return resolved
}

describe('bare file names in chat markdown', () => {
  it('looks a name up in the owner workspace only after the chat directory misses, and opens that file', async () => {
    lookup.mockResolvedValue('docs/specs/logic.md')
    const chat = assets()
    expect(await chat.resolveFiles(['logic.md:12'])).toEqual({ 'logic.md:12': { line: 12 } })
    expect(lookup).toHaveBeenCalledExactlyOnceWith(
      { worktreeId: 'wt', worktreePath: '/ws', runtimeEnvironmentId: null },
      'logic.md'
    )
    chat.openFile('logic.md', 12)
    expect(openDetectedFilePath).toHaveBeenCalledWith(
      '/ws/docs/specs/logic.md',
      12,
      null,
      expect.anything()
    )
  })

  it('does not look up a name the chat directory already holds', async () => {
    fileExists.mockResolvedValue(true)
    expect(await assets().resolveFiles(['logic.md'])).toEqual({ 'logic.md': {} })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('leaves an ambiguous or missing name unresolved', async () => {
    lookup.mockResolvedValue(null)
    expect(await assets().resolveFiles(['logic.md'])).toEqual({ 'logic.md': null })
  })

  it('never looks up an explicit relative path', async () => {
    expect(await assets().resolveFiles(['src/logic.md'])).toEqual({ 'src/logic.md': null })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('offers nothing without an owned workspace', () => {
    context.current = null
    const { result } = renderHook(() => useChatMarkdownWiring('tab'))
    expect(result.current.assets).toBeUndefined()
  })
})
