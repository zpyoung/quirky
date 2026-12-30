import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { mergeTests } from '@playwright/test'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import { DEFAULT_APP_FONT_FAMILY } from '../../src/shared/constants'
import { expect, test as quirkyTest } from './helpers/quirky-app'
import type {} from './helpers/runtime-types'
import { test as storybookTest } from './helpers/storybook-server'
import { compareTerminalScreenshots } from './terminal-screenshot-diff'

const test = mergeTests(quirkyTest, storybookTest)
const viewport = { width: 1280, height: 900 }

test.use({
  channel: 'chrome',
  headless: true,
  viewport,
  deviceScaleFactor: 1,
  quirkyAppExtraArgs: ['--force-device-scale-factor=1']
})
test.describe.configure({ timeout: 120_000 })
test.skip(!process.env.CI, 'Electron and Storybook visual parity runs in CI')

async function captureControl(page: Page, control: Locator): Promise<Buffer> {
  await expect(control).toBeVisible()
  const clip = await control.evaluate(async (element) => {
    // Storybook's play interaction can leave a focus ring on the selected radio.
    const focused = document.activeElement
    if (focused instanceof HTMLElement && element.contains(focused)) {
      focused.blur()
    }
    await document.fonts.ready
    const shell = element.closest('.settings-view-shell')
    const animations = element.getAnimations({ subtree: true })
    if (shell) {
      animations.push(...shell.getAnimations())
    }
    await Promise.all(animations.map((animation) => animation.finished))
    if (element.matches(':hover, :focus-within')) {
      throw new Error('Parity screenshot requires an unhovered, unfocused control')
    }
    const rect = element.getBoundingClientRect()
    return {
      x: Math.round(rect.x + scrollX),
      y: Math.round(rect.y + scrollY),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      scale: 1
    }
  })
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip })
    return Buffer.from(data, 'base64')
  } finally {
    await cdp.detach()
  }
}

async function attach(testInfo: TestInfo, name: string, png: Buffer): Promise<void> {
  const output = testInfo.outputPath('appearance-screenshots', `${name}.png`)
  await mkdir(path.dirname(output), { recursive: true })
  await writeFile(output, png)
  await testInfo.attach(name, { path: output, contentType: 'image/png' })
}

async function compareControl(
  testInfo: TestInfo,
  name: string,
  app: Locator,
  story: Locator
): Promise<void> {
  const [before, after] = await Promise.all([
    captureControl(app.page(), app),
    captureControl(story.page(), story)
  ])
  await Promise.all([
    attach(testInfo, `${name}-before-app`, before),
    attach(testInfo, `${name}-after-storybook`, after)
  ])

  const diff = compareTerminalScreenshots(before, after)
  expect(Number.isFinite(diff.diffRatio), `${name}: PNG dimensions differ`).toBe(true)
  // Different Chromium builds and fractional layout origins can shift antialiased glyph edges.
  // The existing RGBA threshold plus 4% area budget allows that noise, not a different fill or layout.
  expect(diff.diffRatio, `${name}: ${diff.diffPixels} changed pixels`).toBeLessThanOrEqual(0.04)
}

test('matches the live Appearance controls in the light and dark Storybook previews', async ({
  quirkyPage: app,
  page: story,
  storybookOrigin
}, testInfo) => {
  await app.setViewportSize(viewport)
  await app.evaluate(async (appFontFamily) => {
    const store = window.__store?.getState()
    if (!store) {
      throw new Error('Quirky settings store did not initialize')
    }
    await window.api.ui.set({ uiZoomLevel: 0 })
    await store.updateSettingsOrThrow({
      theme: 'light',
      appThemeDark: 'graphite',
      appThemeLight: 'graphite',
      appFontFamily
    })
    store.openSettingsPage()
    store.openSettingsTarget({ pane: 'appearance', repoId: null })
  }, DEFAULT_APP_FONT_FAMILY)
  await expect.poll(() => app.evaluate(() => devicePixelRatio)).toBe(1)
  const themeSelector = (page: Page) => page.getByRole('radiogroup', { name: 'Theme', exact: true })
  const darkThemePicker = (page: Page) =>
    page.getByRole('combobox', { name: 'Dark theme', exact: true })

  for (const { mode, label } of [
    { mode: 'light', label: 'Light' },
    { mode: 'dark', label: 'Dark' }
  ]) {
    await test.step(`${label} Appearance controls`, async () => {
      const url = new URL('/iframe.html', storybookOrigin)
      url.searchParams.set('id', 'settings-appearance--interface-theme')
      url.searchParams.set('viewMode', 'story')
      url.searchParams.set('globals', `theme:${mode}`)
      await story.goto(url.href)
      expect(await story.evaluate(() => devicePixelRatio)).toBe(1)

      // The story's play function selects Light on load, independent of its preview palette.
      const storyTheme = themeSelector(story)
      await expect(storyTheme.getByRole('radio', { name: 'Light', exact: true })).toBeChecked()
      if (mode === 'dark') {
        const selectDark = (page: Page) =>
          themeSelector(page)
            .getByRole('radio', { name: 'Dark', exact: true })
            .evaluate((button) => {
              if (!(button instanceof HTMLButtonElement)) {
                throw new Error('Theme radio is not a button')
              }
              button.click()
            })
        await selectDark(app)
        await selectDark(story)
      }

      for (const page of [app, story]) {
        await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${mode}\\b`))
        await expect(
          themeSelector(page).getByRole('radio', { name: label, exact: true })
        ).toBeChecked()
        await expect(darkThemePicker(page)).toHaveText('Graphite')
        await expect(darkThemePicker(page)).toHaveAttribute('aria-expanded', 'false')
        await page.mouse.move(0, 0)
      }

      await compareControl(testInfo, `theme-selector-${mode}`, themeSelector(app), storyTheme)
      await compareControl(
        testInfo,
        `dark-theme-picker-${mode}`,
        darkThemePicker(app),
        darkThemePicker(story)
      )
    })
  }
})
