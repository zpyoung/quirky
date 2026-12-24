import type { Locator, Page } from '@stablyai/playwright-test'
import { expect } from './quirky-app'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './store'
import {
  waitForActivePaneHookDescriptor,
  waitForActivePanePtyId,
  waitForActiveTerminalManager
} from './terminal'

export async function setupAskPane(page: Page): Promise<{ paneKey: string; worktreeId: string }> {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page, 30_000)
  await waitForActivePanePtyId(page)
  const pane = await waitForActivePaneHookDescriptor(page)
  await expect
    .poll(() =>
      page.evaluate(async (paneKey) => {
        const resolved = await window.api.runtime.call({
          method: 'terminal.resolvePane',
          params: { paneKey }
        })
        return resolved.ok
      }, pane.paneKey)
    )
    .toBe(true)
  return pane
}

export function askRow(page: Page, question: string): Locator {
  return page.locator('[data-needs-you-row]').filter({ hasText: question })
}

export async function openNeedsYou(page: Page): Promise<void> {
  await page
    .getByRole('button', { name: /needs? you$/ })
    .and(page.locator('[data-count]'))
    .click()
}

/** Expands the ask's row, which is where its full card lives. */
export async function openAskCard(page: Page, question: string): Promise<Locator> {
  await openNeedsYou(page)
  await askRow(page, question).getByRole('button', { name: question, exact: true }).click()
  const field = page.getByRole('textbox', { name: question })
  await expect(field).toBeVisible({ timeout: 10_000 })
  return field
}

export async function cancelAsk(page: Page, askId: string): Promise<void> {
  await page.evaluate(
    (id) => window.api.runtime.call({ method: 'ask.cancel', params: { askId: id } }),
    askId
  )
}
