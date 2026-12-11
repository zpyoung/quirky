import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { createPdfFindFixture, createPdfFormFixture } from './helpers/pdf-find-fixture'

const ERROR_TEXT = 'Failed to load PDF preview'

async function settleAndCapture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  // Past the editor's 75ms external-reload debounce and the pdf.js parse.
  await page.waitForTimeout(1500)
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) })
}

test('PDF preview recovers after repeated failed refreshes without showing old pages', async ({
  quirkyPage,
  electronApp,
  seededRepoPath,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  const filePath = path.join(seededRepoPath, 'rebuilt.pdf')
  const finished = createPdfFindFixture()
  const halfWritten = finished.subarray(0, Math.floor(finished.length / 2))
  const pages = quirkyPage.locator('.pdfViewer .page')
  const error = quirkyPage.getByText(ERROR_TEXT)
  writeFileSync(filePath, halfWritten)
  registerPostElectronShutdownCleanup(async () => rmSync(filePath, { force: true }))
  await quirkyPage.evaluate((filePath) => {
    const state = window.__store?.getState()
    if (!state?.activeWorktreeId) {
      throw new Error('Missing fixture worktree')
    }
    state.openFile({
      filePath,
      relativePath: 'rebuilt.pdf',
      worktreeId: state.activeWorktreeId,
      language: 'plaintext',
      mode: 'edit'
    })
  }, filePath)
  // Nothing good has loaded yet, so the broken file shows the error.
  await expect(error).toBeVisible()

  writeFileSync(filePath, finished)
  await settleAndCapture(quirkyPage, testInfo, '1-finished-after-error')
  await expect(error).toBeHidden()
  await expect(pages).toHaveCount(3)

  // A failed refresh must not leave pages from the previous contents visible.
  const firstPage = pages.first().locator('.textLayer')
  writeFileSync(filePath, halfWritten)
  await expect(error).toBeVisible()
  await expect(pages).toHaveCount(0)
  await settleAndCapture(quirkyPage, testInfo, '2-failed-refresh')

  writeFileSync(filePath, '')
  await expect(error).toBeVisible()
  await expect(pages).toHaveCount(0)

  // A distinct finished build, so the swap to the new document is observable.
  writeFileSync(filePath, createPdfFindFixture({ title: 'Next build' }))
  await expect(firstPage).toContainText('Next build - page 1')
  await expect(error).toBeHidden()
  await quirkyPage.screenshot({ path: testInfo.outputPath('3-next-build.png') })
  const windows = await electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((window) => ({
      visible: window.isVisible(),
      focused: window.isFocused()
    }))
  )
  expect(windows.every((window) => !window.visible && !window.focused)).toBe(true)
})

test('PDF form saves persist across reopening and reject an external rebuild without dropping edits', async ({
  quirkyPage,
  seededRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  const relativePath = 'order-form.pdf'
  const filePath = path.join(seededRepoPath, relativePath)
  writeFileSync(filePath, createPdfFormFixture())
  registerPostElectronShutdownCleanup(async () => rmSync(filePath, { force: true }))
  const openForm = () =>
    quirkyPage.evaluate(
      ({ filePath, relativePath }) => {
        const state = window.__store?.getState()
        if (!state?.activeWorktreeId) {
          throw new Error('Missing fixture worktree')
        }
        return state.openFile({
          filePath,
          relativePath,
          worktreeId: state.activeWorktreeId,
          language: 'plaintext',
          mode: 'edit'
        })
      },
      { filePath, relativePath }
    )
  const id = await openForm()
  const field = quirkyPage.locator('.annotationLayer input[name="Customer"]')
  const save = quirkyPage.getByRole('button', { name: 'Save PDF' })
  await expect(field).toHaveValue('Original')
  await field.fill('Saved value')
  await save.click()
  await expect(save).toBeDisabled()
  await expect.poll(() => readFileSync(filePath).includes('Saved value')).toBe(true)
  await quirkyPage.evaluate((id) => window.__store?.getState().closeFile(id), id)
  await expect(field).toHaveCount(0)

  await openForm()
  await expect(field).toHaveValue('Saved value')
  await field.fill('Keep this edit')
  const replacement = createPdfFindFixture({ title: 'New external PDF' })
  writeFileSync(filePath, replacement)
  await save.click()
  const saveCopy = quirkyPage.getByRole('button', { name: 'Save a Copy' })
  await expect(saveCopy).toBeVisible()
  await expect(save).toBeEnabled()
  await expect(field).toHaveValue('Keep this edit')
  expect(readFileSync(filePath)).toEqual(replacement)
  await saveCopy.click()
  await expect(field).toHaveValue('Keep this edit')
  await expect(saveCopy).toBeHidden()
  expect(readFileSync(filePath)).toEqual(replacement)
})
