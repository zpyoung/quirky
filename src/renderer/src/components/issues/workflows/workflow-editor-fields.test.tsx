// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommaListInput, withCurrentOption } from './workflow-editor-fields'

describe('CommaListInput', () => {
  afterEach(cleanup)

  it('shows the reset value and does not recommit stale text on blur', () => {
    const onCommit = vi.fn<(next: string[]) => void>()
    const { rerender } = render(
      <CommaListInput value={[]} onCommit={onCommit} ariaLabel="Labels" />
    )
    const field = screen.getByLabelText<HTMLInputElement>('Labels')

    fireEvent.change(field, { target: { value: 'bug, ui' } })
    fireEvent.blur(field)
    expect(onCommit).toHaveBeenCalledWith(['bug', 'ui'])
    rerender(<CommaListInput value={['bug', 'ui']} onCommit={onCommit} ariaLabel="Labels" />)

    // the draft is discarded
    rerender(<CommaListInput value={[]} onCommit={onCommit} ariaLabel="Labels" />)
    expect(field.value).toBe('')

    onCommit.mockClear()
    fireEvent.blur(field)
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('keeps in-progress typing when the value prop is unchanged', () => {
    const onCommit = vi.fn<(next: string[]) => void>()
    const { rerender } = render(
      <CommaListInput value={['bug']} onCommit={onCommit} ariaLabel="Labels" />
    )
    const field = screen.getByLabelText<HTMLInputElement>('Labels')

    fireEvent.change(field, { target: { value: 'bug, ' } })
    rerender(<CommaListInput value={['bug']} onCommit={onCommit} ariaLabel="Labels" />)

    expect(field.value).toBe('bug, ')
  })
})

describe('withCurrentOption', () => {
  const options = [{ value: 'claude', label: 'Claude' }]

  it('keeps a stored value the list does not offer', () => {
    expect(withCurrentOption(options, 'retired')).toEqual([
      { value: 'claude', label: 'Claude' },
      { value: 'retired', label: 'retired' }
    ])
  })

  it('adds nothing for an unset or listed value', () => {
    expect(withCurrentOption(options, undefined)).toEqual(options)
    expect(withCurrentOption(options, 'claude')).toEqual(options)
  })
})
