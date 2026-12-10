import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, SUPPORTED, test as chatTest } from './helpers/structured-claude-stub'
import {
  countVisibleTerminalPanes,
  splitActiveTerminalPane,
  waitForActiveTerminalManager,
  waitForPaneCount
} from './helpers/terminal'

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(path.dirname(screenshot), { recursive: true })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
  } finally {
    await cdp.detach()
  }
}

test('finds app themes from Settings, paints them live and restores Graphite', async ({
  quirkyPage: page
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await waitForSessionReady(page)
  await page.evaluate(async () => {
    const store = window.__store?.getState()
    await store?.updateSettingsOrThrow({ theme: 'dark', appThemeDark: 'graphite' })
    store?.openSettingsPage()
    store?.openSettingsTarget({ pane: 'appearance', repoId: null })
  })
  const background = () =>
    page
      .locator('html')
      .evaluate((root) => getComputedStyle(root).getPropertyValue('--background').trim())
  const darkPicker = page.getByRole('combobox', { name: 'Dark theme', exact: true })
  const settingsSearch = page.getByPlaceholder('Search settings')
  await settingsSearch.fill('GitHub Dark Dimmed')
  await expect(darkPicker).toHaveText('Graphite')
  await expect.poll(background).toBe('#16171b')

  await darkPicker.click()
  const pickerSearch = page.getByPlaceholder('Search themes…')
  const themeOptions = page.getByRole('listbox', { name: 'Suggestions', exact: true })
  await pickerSearch.fill('dimmed')
  await expect(themeOptions.getByRole('option')).toHaveCount(1)
  await themeOptions.getByRole('option', { name: 'GitHub Dark Dimmed', exact: true }).click()
  await expect.poll(background).toBe('#22272e')
  expect(await page.evaluate(async () => (await window.api.settings.get()).appThemeDark)).toBe(
    'github-dark-dimmed'
  )
  await capture(page, testInfo, 'github-dark-dimmed')

  await settingsSearch.fill('Match Terminal')
  await page.evaluate(() =>
    window.__store?.getState().updateSettingsOrThrow({
      terminalColorOverrides: { background: '#f1eee7', foreground: '#151515' }
    })
  )
  await darkPicker.click()
  await pickerSearch.fill('match terminal')
  await themeOptions.getByRole('option', { name: 'Match Terminal', exact: true }).click()
  await expect(page.locator('html')).toHaveClass(/\blight\b/)
  await expect.poll(background).toBe('#f1eee7')
  await capture(page, testInfo, 'match-terminal-dark-slot-light-palette')

  await darkPicker.click()
  await pickerSearch.fill('graphite')
  await themeOptions.getByRole('option', { name: 'Graphite', exact: true }).click()
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  await expect.poll(background).toBe('#16171b')
})

chatTest(
  'imports a profile backdrop and paints it in split terminals and native chat',
  async ({ quirkyPage: page, electronApp, claudeStub }, testInfo) => {
    chatTest.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
    await page.setViewportSize({ width: 1280, height: 900 })
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    const pickerPath = testInfo.outputPath('picked-wallpaper.png')
    const png = await electronApp.evaluate(({ nativeImage }) => {
      const width = 640
      const height = 360
      const pixels = Buffer.alloc(width * height * 4)
      pixels.fill(Buffer.from([182, 75, 234, 255]), 0, pixels.length / 2)
      pixels.fill(Buffer.from([62, 198, 42, 255]), pixels.length / 2)
      return nativeImage.createFromBitmap(pixels, { width, height }).toPNG().toString('base64')
    })
    await mkdir(path.dirname(pickerPath), { recursive: true })
    await writeFile(pickerPath, Buffer.from(png, 'base64'))
    // Only intercept the picker; validation, decode, profile copy and paint all run normally.
    await electronApp.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [filePath],
        bookmarks: []
      })
    }, pickerPath)

    const root = page.locator('html')
    const image = /data:image\/png;base64,/
    const terminal = page.locator('[data-terminal-overlay-tab-id]:visible').first()
    const media = await page.context().newCDPSession(page)
    const setTransparency = (value: 'reduce' | 'no-preference') =>
      media.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-transparency', value }]
      })
    const setOpacity = (opacity: number) =>
      page.evaluate(
        (value) =>
          window.__store?.getState().updateSettingsOrThrow({
            terminalBackgroundOpacity: value
          }),
        opacity
      )
    const openBackgroundSettings = async (): Promise<void> => {
      await page.evaluate(() => {
        const store = window.__store?.getState()
        store?.openSettingsPage()
        store?.openSettingsTarget({
          pane: 'appearance',
          repoId: null,
          sectionId: 'app-theme-background'
        })
      })
    }

    try {
      await setTransparency('no-preference')
      await setOpacity(1)
      await openBackgroundSettings()
      const choose = page.getByRole('button', { name: 'Choose image…', exact: true })
      await choose.click()
      await expect(page.getByRole('button', { name: 'Replace image…', exact: true })).toBeEnabled()
      await rm(pickerPath)

      await page.evaluate(() => window.__store?.getState().closeSettingsPage())
      await ensureTerminalVisible(page)
      await waitForActiveTerminalManager(page)
      const paneCount = await countVisibleTerminalPanes(page)
      await splitActiveTerminalPane(page, 'vertical')
      await waitForPaneCount(page, paneCount + 1)
      await expect(terminal).toHaveCSS('background-image', 'none')
      await capture(page, testInfo, 'wallpaper-opacity-one')

      await setOpacity(0)
      await expect(terminal).toHaveCSS('background-image', image)
      await expect(root).toHaveCSS('--app-theme-background-surface-opacity', '0')
      await capture(page, testInfo, 'wallpaper-split-opacity-zero')

      await setTransparency('reduce')
      await expect(terminal).toHaveCSS('background-image', 'none')
      await capture(page, testInfo, 'wallpaper-reduced-transparency')
      await setTransparency('no-preference')
      await setOpacity(0.8)
      await expect(terminal).toHaveCSS('background-image', image)
      await expect(root).toHaveCSS('--app-theme-background-surface-opacity', '0.8')
      await capture(page, testInfo, 'wallpaper-split-opacity-08')

      await page.evaluate(
        (override) =>
          window.__store?.getState().updateSettingsOrThrow({
            defaultTuiAgent: 'claude',
            agentCmdOverrides: { claude: override }
          }),
        buildFakeAgentCommandOverride(claudeStub.command)
      )
      const sessionId = await createChatOnHost(page, worktreeId)
      const chatTabId = () =>
        page.evaluate(
          ({ worktreeId, sessionId }) =>
            window.__store
              ?.getState()
              .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
          { worktreeId, sessionId }
        )
      await expect.poll(chatTabId, { timeout: 30_000 }).toBeTruthy()
      const tabId = await chatTabId()
      await page.locator(`[data-testid="sortable-tab"][data-tab-id="${tabId}"]`).click()
      const chat = page.locator(
        `[data-structured-agent-session-overlay-tab-id="${tabId}"] [data-chat-view]`
      )
      await expect(chat).toHaveCSS('background-image', /linear-gradient\(.*data:image\/png;base64,/)
      await capture(page, testInfo, 'wallpaper-native-chat')

      await openBackgroundSettings()
      await page.getByRole('button', { name: 'Remove image', exact: true }).click()
      await expect(choose).toBeEnabled()
      await expect(root).not.toHaveAttribute('data-app-theme-background', '')
    } finally {
      await media.detach()
    }
  }
)
