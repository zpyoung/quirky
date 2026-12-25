// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useUnsavedDiffNotesByRow } from './unsaved-diff-notes'

const openView = () => renderHook(() => useUnsavedDiffNotesByRow())

it('keeps an unsent note for its own diff while other tabs cover it', () => {
  const unsent = { draft: { lineNumber: 5 }, body: 'Needs revision' }
  const first = openView()
  first.result.current('diff-a:file').draftSlot.pending = unsent
  first.unmount()

  const other = openView()
  for (let row = 0; row < 500; row += 1) {
    expect(other.result.current(`diff-b:file-${row}`).draftSlot.pending).toBeNull()
  }
  other.unmount()

  expect(openView().result.current('diff-a:file').draftSlot.pending).toEqual(unsent)
})
