import { describe, expect, it, vi } from 'vitest'

vi.mock('@/store', () => ({ useAppStore: { getState: () => ({}) } }))

import { markdownPreviewLinkEditorOpener } from './markdown-preview-system-link-action'

function makeContext(sourceRoutingWorktreeId: string | null) {
  return {
    sourceOwner: { kind: 'local' } as const,
    sourceRoutingWorktreeId,
    resolvedSourceRuntimeEnvironmentId: null,
    worktreeRoot: '/repo',
    activateMarkdownLink: vi.fn(async () => {})
  }
}

describe('markdownPreviewLinkEditorOpener', () => {
  it('opens the link through the same route as a plain click', () => {
    const context = makeContext('wt-1')

    markdownPreviewLinkEditorOpener('scripts/run.sh', '/repo/README.md', context)?.()

    expect(context.activateMarkdownLink).toHaveBeenCalledWith('scripts/run.sh', {
      sourceFilePath: '/repo/README.md',
      worktreeId: 'wt-1',
      worktreeRoot: '/repo',
      runtimeEnvironmentId: null,
      sourceOwner: { kind: 'local' }
    })
  })

  it('has no editor route without a workspace', () => {
    expect(
      markdownPreviewLinkEditorOpener('run.sh', '/repo/README.md', makeContext(null))
    ).toBeNull()
  })
})
