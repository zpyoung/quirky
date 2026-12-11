import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import type { LoopSnapshot } from '../../src/shared/fork-loops/loop-types'
import { LOCAL_ARTIFACT_CHANNELS } from '../../src/shared/local-artifacts'
import { parseCssRgbColor, type RgbaColor } from '../../src/shared/terminal-title-contrast'
import { expect, test } from './helpers/quirky-app'
import {
  getActiveWorktreeId,
  getWorktreeTabs,
  switchToWorktree,
  waitForActiveWorktree,
  waitForSessionReady
} from './helpers/store'

function tool(page: Page, id: string) {
  return page.locator(`[data-rail-tool="${id}"]`)
}

function railPage(page: Page, id: string) {
  return page.locator(`[data-rail-page="${id}"]`)
}

function more(page: Page) {
  return page
    .locator('[data-rail-stripe="left"]')
    .getByRole('button', { name: 'More', exact: true })
}

async function reset(page: Page): Promise<void> {
  await more(page).click()
  await page.getByRole('menuitem', { name: 'Reset layout', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Reset layout', exact: true })).not.toBeVisible()
}

async function capture(
  page: Page,
  testInfo: TestInfo,
  name: string,
  pixel?: { x: number; y: number; color: RgbaColor }
): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    if (pixel) {
      await expect
        .poll(
          async () => {
            const { data } = await cdp.send('Page.captureScreenshot', {
              format: 'png',
              clip: { x: pixel.x, y: pixel.y, width: 1, height: 1, scale: 1 }
            })
            const [r, g, b] = await page.evaluate(async (png) => {
              const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0))
              const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
              const context = new OffscreenCanvas(1, 1).getContext('2d')
              if (!context) {
                throw new Error('Unable to sample the captured frame')
              }
              context.drawImage(bitmap, 0, 0)
              bitmap.close()
              return Array.from(context.getImageData(0, 0, 1, 1).data)
            }, data)
            return Math.max(
              Math.abs(r - pixel.color.r),
              Math.abs(g - pixel.color.g),
              Math.abs(b - pixel.color.b)
            )
          },
          { message: 'The recovered plugin must paint in the host screenshot' }
        )
        .toBeLessThanOrEqual(2)
    }
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('rail-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

async function setRailTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  await page.evaluate(
    (value) => window.__store?.getState().updateSettingsOrThrow({ theme: value, uiLanguage: 'en' }),
    theme
  )
  const root = expect(page.locator('html'))
  await (theme === 'dark' ? root : root.not).toHaveClass(/\bdark\b/)
}

async function holdRailLoad(
  app: ElectronApplication,
  channel: string,
  condition: { method?: string; result?: { status: 'permission-denied' } } = {}
): Promise<() => Promise<void>> {
  const eventName = `test:release-rail-load:${channel}`
  await app.evaluate(
    ({ ipcMain }, { channel, method, result, eventName }) => {
      if (!('_invokeHandlers' in ipcMain) || !(ipcMain._invokeHandlers instanceof Map)) {
        throw new Error('Missing Electron invoke registry')
      }
      const original = ipcMain._invokeHandlers.get(channel)
      if (typeof original !== 'function') {
        throw new Error(`Missing IPC handler: ${channel}`)
      }
      const requestEvent = `${eventName}:requested`
      const requested = new Promise<void>((resolve) => {
        ipcMain.once(requestEvent, () => resolve())
      })
      const released = new Promise<void>((resolve) => {
        ipcMain.once(eventName, async (_event, acknowledge: () => void) => {
          await requested
          ipcMain.removeHandler(channel)
          ipcMain.handle(channel, original)
          resolve()
          acknowledge()
        })
      })
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async (event, args: { method?: string }) => {
        if (method !== undefined && args?.method !== method) {
          return original(event, args)
        }
        ipcMain.emit(requestEvent)
        await released
        if (result !== undefined) {
          return result
        }
        throw new Error('Fixture load failed')
      })
    },
    { channel, ...condition, eventName }
  )
  return async () => {
    await app.evaluate(
      ({ ipcMain }, name) =>
        new Promise<void>((resolve) => {
          ipcMain.emit(name, undefined, resolve)
        }),
      eventName
    )
  }
}

test('Files and Agent sessions retain their view when a dock is reopened', async ({
  quirkyPage: page
}) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await reset(page)

  const files = tool(page, 'files')
  if ((await files.getAttribute('aria-pressed')) !== 'true') {
    await files.click()
  }
  const filesPanel = page.locator('[data-dock-tool="files"]')
  const fileSearch = filesPanel.getByRole('combobox', { name: 'Search files' })
  await filesPanel.locator('[data-explorer-search-toggle]').click()
  await expect(fileSearch).toBeVisible()
  await fileSearch.fill('retained-file-query')
  await files.click()
  await expect(filesPanel).toHaveCount(0)
  await files.click()
  await expect(fileSearch).toHaveValue('retained-file-query')

  const sessions = tool(page, 'agent-sessions')
  await sessions.click()
  const sessionsPanel = page.locator('[data-dock-tool="agent-sessions"]')
  const sessionSearch = sessionsPanel.getByRole('textbox', { name: 'Search sessions' })
  await sessionSearch.fill('retained-session-query')
  await sessions.click()
  await expect(sessionsPanel).toHaveCount(0)
  await sessions.click()
  await expect(sessionSearch).toHaveValue('retained-session-query')
})

for (const theme of ['dark', 'light'] as const) {
  test(`six slots and Workbench pages in ${theme}`, async ({
    quirkyPage: page,
    electronApp
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 })
    await waitForSessionReady(page)
    await waitForActiveWorktree(page)
    await setRailTheme(page, theme)
    await reset(page)
    await expect(page.locator('[data-dock-slot]')).toHaveCount(2)
    await expect(page.locator('[data-dock-slot="left-top"]')).toHaveAttribute(
      'data-dock-tool',
      'worktrees'
    )
    await expect(page.locator('[data-dock-slot="right-top"]')).toHaveAttribute(
      'data-dock-tool',
      'avatar'
    )
    await capture(page, testInfo, 'workspace-first-launch')

    await tool(page, 'avatar').click()
    await expect(page.locator('[data-dock-slot="right-top"]')).toHaveCount(0)
    await tool(page, 'avatar').click()
    await tool(page, 'needs-you').click()
    await tool(page, 'issues').click()
    await expect(page.locator('[data-dock-slot="left-bottom"]')).toHaveAttribute(
      'data-dock-tool',
      'issues'
    )
    await expect(tool(page, 'needs-you')).toHaveAttribute('aria-pressed', 'false')
    await page
      .locator('[data-dock-tool="issues"]')
      .getByRole('button', { name: 'Open as page' })
      .click()
    await expect(page.locator('[data-dock-page]')).toBeVisible()
    const issues = page.locator('[data-dock-page]')
    await expect(issues.getByText('No issues yet', { exact: true })).toBeVisible()
    await capture(page, testInfo, 'issues-page')
    await issues.getByRole('button', { name: 'New issue', exact: true }).last().click()
    const createIssue = page.getByRole('dialog', { name: 'New issue' })
    await createIssue.getByRole('textbox', { name: 'Issue title' }).fill('Improve workspace notes')
    await createIssue.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(createIssue).not.toBeVisible()
    await issues.getByRole('button', { name: 'All issues', exact: true }).click()
    await expect(issues.locator('[data-issue-id]')).toContainText('Improve workspace notes')
    await capture(page, testInfo, 'issues-populated')
    await page.locator('[data-rail-window-bar]').getByRole('button', { name: 'Go back' }).click()
    await expect(page.locator('[data-dock-slot="left-bottom"]')).toBeVisible()

    await tool(page, 'files').click()
    await tool(page, 'loops').click()
    await expect(page.getByText('No loops running', { exact: true })).toBeVisible()
    const bottom = page.locator('[data-dock-slot="bottom-left"]')
    const frameWidth = await page.locator('[data-dock-frame]').evaluate((node) => node.clientWidth)
    expect(await bottom.evaluate((node) => node.getBoundingClientRect().width)).toBe(frameWidth)
    await capture(page, testInfo, 'loops-empty')
    await tool(page, 'session-info').click()
    await expect(page.locator('[data-dock-slot="bottom-right"]')).toBeVisible()
    const leftResize = page.getByRole('separator', { name: 'Resize left column', exact: true })
    const widthBeforeResize = Number(await leftResize.getAttribute('aria-valuenow'))
    await leftResize.press('ArrowRight')
    await expect(leftResize).toHaveAttribute('aria-valuenow', String(widthBeforeResize + 12))
    const leftWidth = await page
      .locator('[data-dock-slot="left-top"]')
      .evaluate((node) => node.getBoundingClientRect().width)
    const id = await getActiveWorktreeId(page)
    if (!id) {
      throw new Error('No seeded workspace opened')
    }
    await page.evaluate((loop) => window.__store?.getState().applyLoopSnapshot(loop), {
      id: 'acceptance-loop',
      worktreeId: id,
      name: 'Review changed files',
      agent: 'codex',
      preset: 'until-done',
      config: {
        promptSource: { kind: 'repeat', body: 'Review changed files.' },
        pacing: { kind: 'on-idle' },
        sessionPolicy: 'fresh',
        done: {},
        caps: { maxIterations: 5 },
        noProgress: false,
        checkpointCommits: false,
        askBeforeNext: false,
        resumeAtLimitReset: false
      },
      state: 'paused',
      iterationsCompleted: 2,
      detached: false,
      skippedTicks: 0,
      activeMs: 100,
      recentIterations: []
    } satisfies LoopSnapshot)
    await expect(bottom.getByRole('button', { name: /Review changed files/ })).toContainText('2/5')
    await capture(page, testInfo, 'loops-populated')
    const tabs = (await getWorktreeTabs(page, id)).map((tab) => tab.id)
    await capture(page, testInfo, 'workspace-default')
    await page.getByRole('button', { name: 'New tab', exact: true }).first().click()
    await expect(page.getByRole('menuitem', { name: /^New Terminal\b/ })).toBeVisible()
    await capture(page, testInfo, 'workspace-new-tab-menu')
    await page.keyboard.press('Escape')

    await railPage(page, 'automations').click()
    await expect(page.locator('[data-dock-page]')).toBeVisible()
    await expect(bottom).not.toBeVisible()
    await expect(page.locator('[data-rail-stripe]')).toHaveCount(2)
    await capture(page, testInfo, 'automations-empty')
    await page.keyboard.press('Escape')
    await expect(bottom).toBeVisible()
    expect(
      await page
        .locator('[data-dock-slot="left-top"]')
        .evaluate((node) => node.getBoundingClientRect().width)
    ).toBe(leftWidth)
    expect((await getWorktreeTabs(page, id)).map((tab) => tab.id)).toEqual(tabs)

    const automationName = 'Review changed files each morning'
    await page.evaluate(async (name) => {
      const repo = window.__store?.getState().repos[0]
      if (!repo) {
        throw new Error('No project for the automation fixture')
      }
      const result = await window.api.runtime.call({
        method: 'automation.create',
        params: {
          name,
          prompt: 'Review changed files.',
          agentId: 'codex',
          repo: `id:${repo.id}`,
          workspaceMode: 'new_per_run',
          reuseSession: false,
          timezone: 'UTC',
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          dtstart: Date.now(),
          enabled: false,
          missedRunGraceMinutes: 720
        }
      })
      if (!result.ok) {
        throw new Error(result.error.message)
      }
    }, automationName)
    await railPage(page, 'automations').click()
    await expect(page.getByText(automationName, { exact: true })).toBeVisible()
    await capture(page, testInfo, 'automations-populated')

    const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const activeProfileId = await page.evaluate(
      async () => (await window.api.quirkyProfiles.list()).activeProfileId
    )
    const artifacts = path.join(getQuirkyProfileDirectory(activeProfileId, userData), 'artifacts')
    await mkdir(artifacts, { recursive: true })
    await writeFile(path.join(artifacts, 'rail-sample.md'), '# Sample rail artifact\n')
    await railPage(page, 'artifacts').click()
    await expect(page.getByText('rail-sample.md', { exact: true })).toBeVisible()
    await capture(page, testInfo, 'artifacts-page')
    await page.getByRole('checkbox', { name: 'Select rail-sample.md', exact: true }).click()
    await expect(
      page
        .locator('[data-dock-page]')
        .getByRole('status')
        .filter({ hasText: /^1 selected$/ })
    ).toHaveCount(1)
    await capture(page, testInfo, 'artifacts-selection')
    const search = page.getByPlaceholder('Search artifacts')
    await search.fill('unmatched artifact')
    await expect(page.getByText('No matching artifacts', { exact: true })).toBeVisible()
    await capture(page, testInfo, 'artifacts-empty')
    await railPage(page, 'artifacts').click()
    await expect(bottom).toBeVisible()
    await railPage(page, 'automations').click()
    await railPage(page, 'artifacts').click()
    await expect(page.getByText('rail-sample.md', { exact: true })).toBeVisible()
    await page.reload()
    await waitForSessionReady(page)
    await expect(page.locator('[data-dock-page]')).toHaveCount(0)
    await expect(bottom).toBeVisible()

    const release = await holdRailLoad(electronApp, LOCAL_ARTIFACT_CHANNELS.list, {
      result: { status: 'permission-denied' }
    })
    await railPage(page, 'artifacts').click()
    await expect(page.getByText('Loading artifacts', { exact: true })).toBeVisible()
    await capture(page, testInfo, 'artifacts-loading')
    await release()
    await expect(
      page.getByText('Could not read the artifacts folder (permission denied).')
    ).toBeVisible()
    await capture(page, testInfo, 'artifacts-error')
    await railPage(page, 'artifacts').click()

    const transfer = await page.evaluateHandle(() => new DataTransfer())
    await tool(page, 'issues').dispatchEvent('dragstart', { dataTransfer: transfer })
    await expect(page.locator('[data-rail-drop-target]')).toHaveCount(6)
    await capture(page, testInfo, 'workspace-dragging')
    await page
      .locator('[data-rail-group="right-top"]')
      .dispatchEvent('drop', { dataTransfer: transfer })
    await transfer.dispose()
    await expect(
      page.locator('[data-rail-group="right-top"]').locator('[data-rail-tool="issues"]')
    ).toBeVisible()
    await tool(page, 'issues').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Hide from stripe' }).click()
    await expect(tool(page, 'issues')).toHaveCount(0)
    await more(page).click()
    await page.getByRole('menuitemcheckbox', { name: 'Issues', exact: true }).click()
    await expect(tool(page, 'issues')).toBeVisible()

    await page.setViewportSize({ width: 1280, height: 450 })
    await expect(page.locator('[data-rail-folded-dot]')).toBeVisible()
    await expect(tool(page, 'issues')).toBeVisible()
    await more(page).click()
    await expect(page.getByText('Folded (window too short)', { exact: true })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Mobile', exact: true })).toBeVisible()
    await capture(page, testInfo, 'workspace-short')
  })
}

test('first run takes legacy widths and tabs without reopening a saved page', async ({
  quirkyPage: page
}) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await page.evaluate(async () => {
    await window.__store?.getState().updateSettingsOrThrow({ showTasksButton: false })
    await window.api.ui.set({
      sidebarWidth: 280,
      rightSidebarWidth: 340,
      rightSidebarOpen: true,
      rightSidebarTab: 'source-control',
      activeView: 'automations'
    })
    localStorage.removeItem('quirky:app-rail-layout')
  })
  await page.reload()
  await waitForSessionReady(page)
  await expect(page.locator('[data-dock-page]')).toHaveCount(0)
  const panel = page.locator('[data-dock-tool="source-control"]')
  await expect(panel).toBeVisible()
  expect(await panel.evaluate((node) => node.getBoundingClientRect().width)).toBe(340)
  await expect(page.locator('[data-dock-tool="avatar"]')).toBeVisible()
  await expect(railPage(page, 'tasks')).toHaveCount(0)
  await more(page).click()
  await expect(page.getByRole('menuitemcheckbox', { name: 'Tasks', exact: true })).toBeVisible()
})

test('a folder workspace falls back to Files without overwriting Source control', async ({
  quirkyPage: page,
  seededRepoPath
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  const worktreeId = await getActiveWorktreeId(page)
  if (!worktreeId) {
    throw new Error('No seeded workspace opened')
  }
  await reset(page)
  await tool(page, 'source-control').click()
  await page.evaluate(async (folderPath) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('Desktop state unavailable')
    }
    const group = await window.api.projectGroups.create({
      name: 'Design notes',
      parentPath: folderPath,
      createdFrom: 'folder-scan'
    })
    await state.fetchProjectGroups({ runtimeEnvironmentId: null, throwOnError: true })
    const folder = await state.createFolderWorkspace(
      { projectGroupId: group.id, name: 'Design notes', folderPath },
      { runtimeEnvironmentId: null }
    )
    if (!folder) {
      throw new Error('Could not seed the folder workspace')
    }
    state.setActiveFolderWorkspace(folder.id)
  }, seededRepoPath)
  await expect(tool(page, 'source-control')).toHaveCount(0)
  await expect(tool(page, 'checks')).toHaveCount(0)
  await expect(page.locator('[data-dock-slot="right-bottom"]')).toHaveAttribute(
    'data-dock-tool',
    'files'
  )
  for (const theme of ['light', 'dark'] as const) {
    await setRailTheme(page, theme)
    await capture(page, testInfo, `workspace-folder-${theme}`)
  }
  await switchToWorktree(page, worktreeId)
  await expect(page.locator('[data-dock-slot="right-bottom"]')).toHaveAttribute(
    'data-dock-tool',
    'source-control'
  )
})

test('captures Automations loading and a retryable list failure', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await setRailTheme(page, 'dark')
  const release = await holdRailLoad(electronApp, 'runtime:call', { method: 'automation.list' })
  await railPage(page, 'automations').click()
  const automations = page.locator('[data-dock-page]')
  await expect(automations.getByLabel('Loading automations', { exact: true })).toBeVisible()
  await capture(page, testInfo, 'automations-loading')
  await release()
  await expect(automations.getByRole('alert')).toHaveText(
    /could not (?:be loaded|load automations)/i
  )
  await expect(automations.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled()
  await capture(page, testInfo, 'automations-error')
})

test('captures plugin panel loading, failure and recovery', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await setRailTheme(page, 'dark')

  const source = testInfo.outputPath('rail-panel-fixture')
  await mkdir(source, { recursive: true })
  await writeFile(
    path.join(source, 'panel.html'),
    '<h1 style="margin:0;padding:12px;background:var(--primary);color:var(--primary-foreground)">Rail fixture ready</h1>'
  )
  await writeFile(
    path.join(source, 'quirky-plugin.json'),
    JSON.stringify({
      manifestVersion: 1,
      id: 'rail-fixture',
      publisher: 'quirky-tests',
      name: 'Rail fixture',
      version: '1.0.0',
      engines: { quirky: '>=1.4.0' },
      pluginApi: 1,
      capabilities: [],
      contributes: { panels: [{ id: 'rail', title: 'Rail fixture', entry: 'panel.html' }] }
    })
  )
  const panel = await page.evaluate(async (pluginPath) => {
    await window.__store?.getState().updateSettingsOrThrow({ pluginSystemEnabled: true })
    await window.api.plugins.refresh()
    const installed = await window.api.plugins.install({ kind: 'local-path', path: pluginPath })
    if (!installed.ok) {
      throw new Error(installed.error)
    }
    const approved = await window.api.plugins.consent({
      pluginKey: installed.pluginKey,
      reviewedFingerprint: installed.consentFingerprint,
      decision: 'approve'
    })
    const entry = approved.find((plugin) => plugin.pluginKey === installed.pluginKey)?.panels[0]
    if (!entry) {
      throw new Error('The approved fixture has no panel')
    }
    return { tabKey: entry.tabKey, title: entry.title }
  }, source)

  const release = await holdRailLoad(electronApp, 'plugins:readPanelEntry')
  await tool(page, panel.tabKey).click()
  const dock = page.locator(`[data-dock-tool="${panel.tabKey}"]`)
  await expect(dock.getByText('Loading plugin panel...', { exact: true })).toBeVisible()
  await capture(page, testInfo, 'plugin-panel-loading')
  await release()
  await expect(dock.getByRole('alert')).toHaveText('The plugin panel could not be loaded.')
  await capture(page, testInfo, 'plugin-panel-error')
  await dock.getByRole('button', { name: 'Reload', exact: true }).click()
  const heading = dock.frameLocator(`iframe[title="${panel.title}"]`).getByRole('heading', {
    name: 'Rail fixture ready'
  })
  await expect(heading).toBeVisible()
  const bounds = await heading.boundingBox()
  const color = parseCssRgbColor(
    await heading.evaluate((node) => getComputedStyle(node).backgroundColor)
  )
  if (!bounds || !color || color.a !== 1) {
    throw new Error('The recovered plugin heading did not expose its opaque fixture color')
  }
  await capture(page, testInfo, 'plugin-panel-reloaded', {
    x: bounds.x + 4,
    y: bounds.y + 4,
    color
  })
})

test.describe('new profile', () => {
  test.use({ seedTestRepo: false })

  test('opens Worktrees and Avatar without a workspace', async ({ quirkyPage: page }, testInfo) => {
    await waitForSessionReady(page)
    await expect(page.locator('[data-dock-slot]')).toHaveCount(2)
    await expect(
      page
        .locator('[data-dock-tool="worktrees"]')
        .getByRole('button', { name: 'Add project', exact: true })
    ).toBeVisible()
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (value) => window.__store?.getState().updateSettingsOrThrow({ theme: value }),
        theme
      )
      await expect
        .poll(() => page.locator('html').evaluate((html) => html.classList.contains('dark')))
        .toBe(theme === 'dark')
      await capture(page, testInfo, `workspace-empty-${theme}`)
    }
  })
})
