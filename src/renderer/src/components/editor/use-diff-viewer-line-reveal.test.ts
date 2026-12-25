// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, expect, it, vi } from 'vitest'
import { stubMonacoBrowserApis } from './monaco-browser-api-stubs.test-fixture'
import { modifiedLineOf, useDiffViewerLineReveal } from './use-diff-viewer-line-reveal'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const change = (original: [number, number], modified: [number, number]) => ({
  originalStartLineNumber: original[0],
  originalEndLineNumber: original[1],
  modifiedStartLineNumber: modified[0],
  modifiedEndLineNumber: modified[1]
})

it('follows a line of the original text into the modified one', () => {
  // Two lines added after line 2, lines 5 and 6 replaced by one, line 9 removed.
  const changes = [change([2, 0], [3, 4]), change([5, 6], [7, 7]), change([9, 9], [9, 0])]
  expect([1, 2, 3, 5, 6, 7, 9, 10].map((line) => modifiedLineOf(line, changes))).toEqual([
    1, 2, 5, 7, 7, 8, 9, 10
  ])
})

it('shows the first line when everything was removed', () => {
  expect(modifiedLineOf(4, [change([1, 8], [0, 0])])).toBe(1)
})

it.each(['original', 'modified'] as const)(
  'unfolds the line it opens at in the %s text',
  async (diffSide) => {
    stubMonacoBrowserApis()
    // Without the stubbed worker Monaco compares on this thread, and the diff here has to finish.
    vi.unstubAllGlobals()
    const text = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join('\n')
    const diff = monaco.editor.createDiffEditor(
      document.body.appendChild(document.createElement('div')),
      {
        automaticLayout: false,
        dimension: { width: 1000, height: 300 },
        lineHeight: 20,
        renderSideBySideInlineBreakpoint: 0,
        hideUnchangedRegions: { enabled: true }
      }
    )
    const original = monaco.editor.createModel(text)
    const modified = monaco.editor.createModel(text.replace('line 10\n', 'changed\n'))
    diff.setModel({ original, modified })
    const reveal = {
      filePath: 'file.ts',
      fileId: 'diff',
      line: 60,
      column: 1,
      matchLength: 0,
      diffSide
    }

    renderHook(() => useDiffViewerLineReveal({ current: diff }, diff.getModifiedEditor(), reveal))

    const pane = diffSide === 'original' ? diff.getOriginalEditor() : diff.getModifiedEditor()
    await waitFor(() => expect(pane.getPosition()?.lineNumber).toBe(60))
    expect(pane.getTopForLineNumber(61) - pane.getTopForLineNumber(60)).toBe(20)
    diff.dispose()
    original.dispose()
    modified.dispose()
  }
)
