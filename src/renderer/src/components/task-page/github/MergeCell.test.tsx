// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PRMergeCell } from './MergeCell'

vi.mock('@/store', () => ({ useAppStore: () => ({ kind: 'local' }) }))
vi.mock('@/components/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => vi.fn()
}))

const item: GitHubWorkItem = {
  id: 'pr:38',
  type: 'pr',
  number: 38,
  title: 'docs(list): give listing by size its own README section',
  state: 'open',
  url: 'https://github.com/zpyoung/workday-pando/pull/38',
  labels: [],
  author: 'zpyoung',
  updatedAt: '2026-12-23T00:00:00Z',
  repoId: 'pando',
  branchName: 'docs/list-by-size',
  baseRefName: 'wrk4-19-show-how-much-disk-space',
  mergeDependency: { number: 37, headRefName: 'wrk4-19-show-how-much-disk-space' },
  checksSummary: { state: 'success', total: 1, passed: 1, failed: 0, pending: 0, neutral: 0 }
}

afterEach(cleanup)

describe('Pando #38 merge cell', () => {
  it('names its parent and destination and disables every direct merge method', async () => {
    const run = vi.fn()
    render(
      <TooltipProvider>
        <PRMergeCell
          item={item}
          repo={{ id: 'pando', path: '/pando', displayName: 'Pando', badgeColor: '', addedAt: 1 }}
          workItemMutation={{ run, isIntentPending: () => false }}
        />
      </TooltipProvider>
    )
    expect(screen.getByText('Into wrk4-19-show-how-much-disk-space')).toBeTruthy()
    const trigger = screen.getByRole('button', { name: 'Waiting for #37' })
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    for (const name of ['Squash and merge', 'Create merge commit', 'Rebase and merge']) {
      const method = await screen.findByRole('menuitem', { name })
      expect(method.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(method)
    }
    expect(run).not.toHaveBeenCalled()
    expect(
      screen.getByRole('menuitem', { name: 'Open GitHub merge box' }).getAttribute('aria-disabled')
    ).not.toBe('true')
  })

  it('keeps all merge methods available for a PR targeting the default branch', async () => {
    render(
      <TooltipProvider>
        <PRMergeCell
          item={{ ...item, baseRefName: 'main', mergeDependency: undefined }}
          repo={{ id: 'pando', path: '/pando', displayName: 'Pando', badgeColor: '', addedAt: 1 }}
          workItemMutation={{ run: vi.fn(), isIntentPending: () => false }}
        />
      </TooltipProvider>
    )
    fireEvent.keyDown(screen.getByRole('button', { name: 'Checks passed' }), { key: 'ArrowDown' })
    for (const name of ['Squash and merge', 'Create merge commit', 'Rebase and merge']) {
      const method = await screen.findByRole('menuitem', { name })
      expect(method.getAttribute('aria-disabled')).not.toBe('true')
    }
  })

  it('keeps the actual destination visible when dependency metadata is unavailable', () => {
    render(
      <TooltipProvider>
        <PRMergeCell
          item={{ ...item, mergeDependency: undefined }}
          repo={null}
          workItemMutation={{ run: vi.fn(), isIntentPending: () => false }}
        />
      </TooltipProvider>
    )
    expect(screen.getByRole('button', { name: 'Checks passed' })).toBeTruthy()
    expect(screen.getByText('Into wrk4-19-show-how-much-disk-space')).toBeTruthy()
  })
})
