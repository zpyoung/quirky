import { openSidebarWorkspaceComposer } from './helpers/sidebar-project-dialog'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import type { LinearIssue } from '../../src/shared/linear/issue-types'
import type { LinearConnectionStatus } from '../../src/shared/linear/workspace-types'

const LINEAR_URL =
  'https://linear.app/stably/issue/STA-4084/restore-osc-133-shell-integration-when-an-exec-in-user-rc-files-strips'
const EXPECTED_WORKSPACE_NAME = 'sta-4084-restore-osc-133-shell-integration-when'

const LINEAR_ISSUE: LinearIssue = {
  id: 'linear-sta-4084',
  workspaceId: 'workspace-1',
  workspaceName: 'Stably',
  identifier: 'STA-4084',
  title: 'Restore OSC 133 shell integration when an exec in user rc files strips',
  branchName: 'sta-4084-restore-osc-133-shell-integration',
  url: LINEAR_URL,
  state: { name: 'Todo', type: 'unstarted', color: '#999999' },
  team: { id: 'team-sta', name: 'Stably', key: 'STA' },
  labels: [],
  labelIds: [],
  priority: 2,
  estimate: null,
  updatedAt: '2026-08-12T00:00:00.000Z'
}

const LINEAR_STATUS: LinearConnectionStatus = {
  connected: true,
  viewer: null,
  activeWorkspaceId: 'workspace-other',
  selectedWorkspaceId: 'workspace-other',
  workspaces: [
    {
      id: 'workspace-other',
      displayName: 'Other User',
      email: null,
      organizationId: 'organization-other',
      organizationName: 'Other',
      organizationUrlKey: 'other'
    },
    {
      id: 'workspace-1',
      displayName: 'Stably User',
      email: null,
      organizationId: 'organization-stably',
      organizationName: 'Stably',
      organizationUrlKey: 'stably'
    }
  ]
}

function pasteChord(): string {
  return process.platform === 'darwin' ? 'Meta+V' : 'Control+V'
}

async function installLinearFixture(
  electronApp: ElectronApplication,
  page: Page,
  issue: LinearIssue | null = LINEAR_ISSUE,
  holdLookup = false
) {
  const lookup = await electronApp.evaluateHandle(
    ({ ipcMain }, fixture) => {
      let pending = false
      let gate = fixture.holdLookup ? Promise.withResolvers<void>() : undefined

      ipcMain.removeHandler('linear:status')
      ipcMain.handle('linear:status', () => fixture.status)
      ipcMain.removeHandler('linear:searchIssues')
      ipcMain.handle('linear:searchIssues', () => [])
      ipcMain.removeHandler('linear:listIssues')
      ipcMain.handle('linear:listIssues', () => ({ items: [], hasMore: false }))
      ipcMain.removeHandler('linear:getIssue')
      ipcMain.handle(
        'linear:getIssue',
        async (_event, args: { id: string; workspaceId?: string }) => {
          if (
            args.workspaceId !== fixture.target.workspaceId ||
            (args.id !== fixture.target.identifier && args.id !== fixture.target.id)
          ) {
            return null
          }
          pending = gate !== undefined
          await gate?.promise
          return fixture.issue
        }
      )

      return {
        pending: () => pending,
        release: () => {
          if (!pending || !gate) {
            throw new Error('Linear lookup is not held')
          }
          pending = false
          gate.resolve()
          gate = undefined
        }
      }
    },
    { status: LINEAR_STATUS, target: LINEAR_ISSUE, issue, holdLookup }
  )
  await page.evaluate(async () => {
    const store = window.__store
    if (!store) {
      throw new Error('window.__store is not available')
    }
    await store.getState().checkLinearConnection(true)
  })
  return lookup
}

async function pasteLinearUrl(page: Page, input: ReturnType<Page['locator']>): Promise<void> {
  await page.evaluate((text) => window.api.ui.writeClipboardText(text), LINEAR_URL)
  // X selection ownership is async; pasting before it lands delivers stale text.
  await expect
    .poll(() => page.evaluate(() => window.api.ui.readClipboardText()), { timeout: 5_000 })
    .toBe(LINEAR_URL)
  await input.focus()
  await page.keyboard.press(pasteChord())
}

async function openJumpPalette(electronApp: ElectronApplication, page: Page): Promise<void> {
  // Headless Playwright keys bypass Electron's before-input-event shortcut path.
  const window = await electronApp.browserWindow(page)
  try {
    await window.evaluate((owner) => owner.webContents.send('ui:toggleWorktreePalette'))
  } finally {
    await window.dispose()
  }
}

test.describe('Linear URL workspace entry', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
    await waitForActiveWorktree(quirkyPage)
  })

  test('pasting into the composer selects the Linear issue without ArrowDown', async ({
    electronApp,
    quirkyPage
  }, testInfo) => {
    const lookup = await installLinearFixture(electronApp, quirkyPage, LINEAR_ISSUE, true)
    await openSidebarWorkspaceComposer(quirkyPage)
    const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
    const input = dialog.locator('[data-workspace-name-input="true"]')
    await expect(input).toBeVisible()

    await pasteLinearUrl(quirkyPage, input)
    await expect(input).toHaveValue(LINEAR_URL)
    await expect.poll(() => lookup.evaluate((fixture) => fixture.pending())).toBe(true)
    await input.press('Enter')
    await expect(input).toHaveValue(LINEAR_URL)
    await expect(dialog.locator('[data-workspace-source-pill="true"]')).toHaveCount(0)
    await lookup.evaluate((fixture) => fixture.release())
    await lookup.dispose()

    const issueRow = quirkyPage.getByRole('option', {
      name: `${LINEAR_ISSUE.identifier} ${LINEAR_ISSUE.title}`,
      exact: true
    })
    const useNameRow = quirkyPage.getByRole('option', {
      name: `Use "${LINEAR_URL}" as workspace name`,
      exact: true
    })
    await expect(useNameRow).toBeVisible()
    await expect(useNameRow).not.toHaveAttribute('data-selected', 'true')
    await expect(issueRow).toContainText(LINEAR_ISSUE.title)
    await expect(issueRow).toHaveAttribute('data-selected', 'true')
    await testInfo.attach('linear-url-smart-entry-selected.png', {
      body: await dialog.screenshot(),
      contentType: 'image/png'
    })

    await input.press('Enter')
    const sourcePill = dialog.locator('[data-workspace-source-pill="true"]')
    await expect(sourcePill).toContainText(LINEAR_ISSUE.title)
    await expect(dialog.getByPlaceholder('Workspace name')).toHaveValue(EXPECTED_WORKSPACE_NAME)
    await expect(dialog.getByRole('button', { name: /Create (Workspace|Worktree)/i })).toBeEnabled()
    await testInfo.attach('linear-url-smart-entry-composer.png', {
      body: await dialog.screenshot(),
      contentType: 'image/png'
    })
  })

  test('a Linear URL lookup miss falls back to an arbitrary workspace name', async ({
    electronApp,
    quirkyPage
  }) => {
    await (await installLinearFixture(electronApp, quirkyPage, null)).dispose()
    await openSidebarWorkspaceComposer(quirkyPage)
    const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
    const input = dialog.locator('[data-workspace-name-input="true"]')

    await pasteLinearUrl(quirkyPage, input)
    const useNameRow = quirkyPage.getByRole('option', {
      name: `Use "${LINEAR_URL}" as workspace name`,
      exact: true
    })
    await expect(useNameRow).toHaveAttribute('data-selected', 'true')
    await expect(input).not.toHaveAttribute('aria-busy', 'true')

    await input.press('Enter')
    await expect(input).toHaveValue(LINEAR_URL)
    await expect(dialog.locator('[data-workspace-source-pill="true"]')).toHaveCount(0)
    const suggestions = dialog.locator('[data-workspace-source-suggestions="true"]')
    if (await suggestions.isVisible()) {
      await input.press('Escape')
    }
    await expect(input).not.toHaveAttribute('aria-busy', 'true')
    await input.press('Enter')
    await expect(dialog.locator('[data-agent-launch-picker-trigger]')).toBeFocused()
  })

  test('pasting into Cmd+J previews the Linear issue and opens the linked composer', async ({
    electronApp,
    quirkyPage
  }, testInfo) => {
    await (await installLinearFixture(electronApp, quirkyPage)).dispose()
    await openJumpPalette(electronApp, quirkyPage)
    const palette = quirkyPage.getByRole('dialog', { name: 'Jump to...' })
    const input = palette.getByRole('combobox')
    await expect(input).toBeVisible()

    await pasteLinearUrl(quirkyPage, input)

    const preview = palette.locator(
      '[data-cmd-j-linear-issue-preview="true"][data-cmd-j-linear-issue-state="resolved"]'
    )
    await expect(preview).toContainText(LINEAR_ISSUE.identifier)
    await expect(preview).toContainText(LINEAR_ISSUE.title)
    await expect(preview).toHaveAttribute('data-selected', 'true')
    await testInfo.attach('linear-url-cmd-j-preview.png', {
      body: await palette.screenshot(),
      contentType: 'image/png'
    })

    await input.press('Enter')
    const dialog = quirkyPage.getByRole('dialog', { name: /Create (Workspace|Worktree)/i })
    const sourcePill = dialog.locator('[data-workspace-source-pill="true"]')
    await expect(sourcePill).toContainText(LINEAR_ISSUE.title)
    await expect(dialog.getByPlaceholder('Workspace name')).toHaveValue(EXPECTED_WORKSPACE_NAME)
    await expect(dialog.getByRole('button', { name: /Create (Workspace|Worktree)/i })).toBeEnabled()
    await testInfo.attach('linear-url-cmd-j-composer.png', {
      body: await dialog.screenshot(),
      contentType: 'image/png'
    })
  })
})
