// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useShortcutLabel', () => ({ useShortcutKeyComboDetails: () => [] }))

import { IssuesToolbar } from './IssuesToolbar'

function renderToolbar(readOnly: boolean): void {
  render(
    <IssuesToolbar
      title="All issues"
      filters={{}}
      labels={[]}
      worktreeOptions={[]}
      viewMode="list"
      showViewControls={false}
      readOnly={readOnly}
      onFiltersChange={vi.fn()}
      onViewModeChange={vi.fn()}
      onNewIssue={vi.fn()}
    />
  )
}

describe('IssuesToolbar', () => {
  afterEach(cleanup)

  it('disables New issue in read-only mode', () => {
    renderToolbar(true)
    expect(screen.getByRole('button', { name: /new issue/i }).hasAttribute('disabled')).toBe(true)
  })

  it('enables New issue otherwise', () => {
    renderToolbar(false)
    expect(screen.getByRole('button', { name: /new issue/i }).hasAttribute('disabled')).toBe(false)
  })
})
