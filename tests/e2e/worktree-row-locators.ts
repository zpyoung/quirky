import type { Page } from '@stablyai/playwright-test'

export function worktreeRow(page: Page, worktreeId: string) {
  // Why: the tab-group strip also carries data-worktree-id and comes first in the DOM, but never has aria-current; the sidebar row is the option inside the sidebar.
  return page
    .locator(
      `[data-worktree-sidebar] [role="option"][data-worktree-id=${JSON.stringify(worktreeId)}]`
    )
    .first()
}

export function worktreeRowSurface(page: Page, worktreeId: string) {
  return worktreeRow(page, worktreeId).locator('[data-worktree-card-surface]').first()
}
