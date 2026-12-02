// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IssueEditableText, type TextSaveOutcome } from './IssueEditableText'

describe('IssueEditableText', () => {
  afterEach(cleanup)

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
      // the follow-up save stays in flight so the field still shows the draft it is saving
      .mockImplementation(() => new Promise<TextSaveOutcome>(() => undefined))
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

  it('does not resave text typed during a save that conflicted', async () => {
    let finishFirst: (outcome: TextSaveOutcome) => void = () => undefined
    const onCommit = vi
      .fn<(text: string, base: number) => Promise<TextSaveOutcome>>()
      .mockImplementationOnce(
        () =>
          new Promise<TextSaveOutcome>((resolve) => {
            finishFirst = resolve
          })
      )
      .mockResolvedValue({ kind: 'conflict' })
    const props = { multiline: true, disabled: false, ariaLabel: 'Description', onCommit }
    const { rerender } = render(<IssueEditableText {...props} value="a" baseRevision={1} />)
    const field = screen.getByLabelText<HTMLTextAreaElement>('Description')

    fireEvent.change(field, { target: { value: 'ab' } })
    fireEvent.blur(field)
    fireEvent.change(field, { target: { value: 'abc' } })
    // an agent's concurrent edit lands while the first save is in flight
    rerender(<IssueEditableText {...props} value="agent edit" baseRevision={2} />)
    await act(async () => finishFirst({ kind: 'conflict' }))

    expect(field.value).toBe('abc')
    expect(onCommit).toHaveBeenCalledTimes(1)
    fireEvent.blur(field)
    expect(onCommit).toHaveBeenLastCalledWith('abc', 1)
  })
})
