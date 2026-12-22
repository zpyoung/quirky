// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'

vi.mock('../../store', () => ({
  useAppStore: (selector: (state: { settingsSearchQuery: string }) => unknown) =>
    selector({ settingsSearchQuery: '' })
}))

import { DiffShowWhitespaceRow, EditorWordWrapRow } from './editor-setting-rows'

afterEach(cleanup)

describe.each([
  { key: 'editorWordWrap', Row: EditorWordWrapRow, unset: 'On' },
  { key: 'diffShowWhitespace', Row: DiffShowWhitespaceRow, unset: 'Off' }
])('$key row', ({ key, Row, unset }) => {
  function renderRow(value: boolean | undefined) {
    const updateSettings = vi.fn()
    render(
      <Row
        settings={{ ...getDefaultSettings('/test/home'), [key]: value }}
        updateSettings={updateSettings}
      />
    )
    return updateSettings
  }

  it.each([
    [undefined, unset],
    [true, 'On'],
    [false, 'Off']
  ])('shows a saved %s as %s', (value, label) => {
    renderRow(value)
    expect(screen.getByRole('radio', { name: label }).getAttribute('aria-checked')).toBe('true')
  })

  it.each([true, false])('saves only its own setting when changed to %s', (next) => {
    const updateSettings = renderRow(!next)
    fireEvent.click(screen.getByRole('radio', { name: next ? 'On' : 'Off' }))
    expect(updateSettings.mock.calls).toEqual([[{ [key]: next }]])
  })

  it('does not save when the current choice is pressed again', () => {
    const updateSettings = renderRow(true)
    fireEvent.click(screen.getByRole('radio', { name: 'On' }))
    expect(updateSettings).not.toHaveBeenCalled()
  })
})
