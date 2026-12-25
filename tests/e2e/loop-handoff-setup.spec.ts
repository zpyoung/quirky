import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

test('lets a new loop choose what each iteration inherits', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(
    (worktreeId) => window.__store?.getState().openLoopSetup({ worktreeId }),
    worktreeId
  )
  const dialog = page.getByRole('dialog', { name: 'New loop' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Advanced', exact: true }).click()
  const inherits = dialog
    .getByRole('combobox')
    .filter({ hasText: /Follow the session setting|Verified results only/ })
  await expect(inherits).toHaveText('Follow the session setting')
  await expect(dialog.getByLabel('Files to point new sessions to')).toHaveCount(0)

  await inherits.click()
  await page.getByRole('option', { name: 'Verified results only', exact: true }).click()
  await expect(inherits).toHaveText('Verified results only')
  const files = dialog.getByLabel('Files to point new sessions to')
  await files.fill('docs/plan.md')
  await files.scrollIntoViewIfNeeded()

  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Page.captureScreenshot', { format: 'png' })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const directory = testInfo.outputPath('appearance-screenshots')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'loop-handoff-setup.png'), Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
})
