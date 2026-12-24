import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  applyWorkspaceCleanupPolicy,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupScanResult
} from '../../src/shared/workspace-cleanup'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

function candidate(
  displayName: string,
  blockers: WorkspaceCleanupCandidate['blockers'] = [],
  paths: string[] = []
): WorkspaceCleanupCandidate {
  return applyWorkspaceCleanupPolicy({
    worktreeId: `pando::/workday-pando/${displayName}`,
    repoId: 'pando',
    repoName: 'workday-pando',
    connectionId: null,
    executionHostId: 'local',
    displayName,
    branch: displayName,
    path: `/workday-pando/${displayName}`,
    reasons: ['merged'],
    blockers,
    lastActivityAt: Date.now() - 40 * 86_400_000,
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null,
      retainedDoneAgentCount: 0
    },
    git: {
      clean: true,
      upstreamAhead: 0,
      upstreamBehind: 0,
      checkedAt: Date.now(),
      merge: { headInDefaultBranch: true, aheadOfDefault: 0 },
      atRiskLocalFiles: { count: paths.length, paths, samplePaths: paths, complete: true }
    },
    fingerprint: displayName
  })
}

test('Pando cleanup distinguishes generated hooks, saved work, and an unchecked pull request', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const scan: WorkspaceCleanupScanResult = {
    scannedAt: Date.now(),
    candidates: [
      candidate('empty-list-hint'),
      candidate('fix-remove-bugs'),
      candidate('changelog-and-help', ['ignored-files'], ['.memsearch/']),
      candidate('wrk4-8-let-me-leave-a-note', ['ignored-files'], ['.husky/_/my-notes.md']),
      candidate('wrk4-19-show-how-much-disk-space', ['pr-state-unknown'])
    ],
    errors: []
  }
  await page.evaluate((scan) => {
    const store = window.__store
    if (!store) {
      throw new Error('Quirky store is unavailable')
    }
    store.setState({
      workspaceCleanupScan: scan,
      workspaceCleanupLoading: false,
      workspaceCleanupError: null,
      workspaceCleanupDismissals: {},
      scanWorkspaceCleanup: async () => scan,
      hydrateWorkspaceCleanupFromCache: async () => false,
      hydrateWorkspaceSpaceFromCache: async () => false
    })
    store.getState().openModal('workspace-cleanup')
  }, scan)
  const dialog = page.getByRole('dialog', { name: 'Review workspaces' })
  await expect(dialog).toBeVisible()

  const uncheckedRow = dialog
    .locator('[class~="group/row"]')
    .filter({ hasText: 'wrk4-19-show-how-much-disk-space' })
  await uncheckedRow.getByRole('button', { name: 'Expand details' }).click()
  await expect(uncheckedRow.getByText("Pull request state couldn't be checked")).toBeVisible()

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(async (theme) => {
      await window.__store?.getState().updateSettingsOrThrow({ theme })
    }, theme)
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
    for (const group of ['nothing-local', 'local-files', 'cannot-delete'] as const) {
      await page.locator(`#workspace-cleanup-group-tab-${group}`).click()
      if (group === 'nothing-local') {
        await expect(
          dialog
            .locator('[data-workspace-cleanup-row-name]')
            .filter({ hasText: /^empty-list-hint$/ })
        ).toBeVisible()
        await expect(
          dialog
            .locator('[data-workspace-cleanup-row-name]')
            .filter({ hasText: /^fix-remove-bugs$/ })
        ).toBeVisible()
        await expect(
          dialog
            .locator('[data-workspace-cleanup-row-name]')
            .filter({ hasText: /^wrk4-19-show-how-much-disk-space$/ })
        ).toBeVisible()
        await expect(dialog.getByRole('checkbox', { name: /Select empty-list-hint/ })).toBeEnabled()
        await expect(dialog.getByRole('checkbox', { name: /Select wrk4-19/ })).toBeEnabled()
        await expect(
          dialog.getByText("Pull request state couldn't be checked", { exact: true })
        ).toBeVisible()
        await expect(dialog.getByText(/pull request still open/i)).toHaveCount(0)
      } else if (group === 'local-files') {
        await expect(dialog.getByText('Ignored files: .memsearch/', { exact: true })).toBeVisible()
        await expect(
          dialog.getByText('Ignored files: .husky/_/my-notes.md', { exact: true })
        ).toBeVisible()
      } else {
        await expect(dialog.locator('[data-workspace-cleanup-row-name]')).toHaveCount(0)
        await expect(
          dialog.getByText("Can't delete the project's main checkout.", { exact: true })
        ).toHaveCount(0)
      }
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          })
      )
      const cdp = await page.context().newCDPSession(page)
      try {
        await cdp.send('Page.captureScreenshot', { format: 'png' })
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
        const name = `pando-cleanup-${group}-${theme}`
        const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
        await mkdir(path.dirname(screenshot), { recursive: true })
        await writeFile(screenshot, Buffer.from(data, 'base64'))
        await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
      } finally {
        await cdp.detach()
      }
    }
  }
})
