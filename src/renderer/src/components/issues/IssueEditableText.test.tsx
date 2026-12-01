// @vitest-environment happy-dom

import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { IssueEditableText, type TextSaveOutcome } from './IssueEditableText'

describe('IssueEditableText', () => {
  it('keeps and saves text typed while an earlier save is in flight', async () => {
    let finishFirst: (outcome: TextSaveOutcome) => void = () => undefined
    const onCommit = vi
      .fn<(text: string, base: number) => Promise<TextSaveOutcome>>()
      .mockImplementationOnce(
        () =>
          new Promise<TextSaveOutcome>((resolve) => {
            finishFirst = resolve
          })
      )
      .mockResolvedValue({ kind: 'saved' })
    const props = { multiline: true, disabled: false, ariaLabel: 'Description', onCommit }
    const { rerender } = render(<IssueEditableText {...props} value="a" baseRevision={1} />)
    const field = screen.getByLabelText<HTMLTextAreaElement>('Description')

    fireEvent.change(field, { target: { value: 'ab' } })
    fireEvent.blur(field)
    expect(onCommit).toHaveBeenCalledWith('ab', 1)

    fireEvent.change(field, { target: { value: 'abc' } })
    rerender(<IssueEditableText {...props} value="ab" baseRevision={2} />)
    await act(async () => finishFirst({ kind: 'saved' }))

    expect(field.value).toBe('abc')
    expect(onCommit).toHaveBeenLastCalledWith('abc', 2)
    expect(onCommit).toHaveBeenCalledTimes(2)
  })
})
