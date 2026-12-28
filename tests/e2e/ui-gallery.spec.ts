import { expect, test, type Locator, type Page } from '@stablyai/playwright-test'
import { assertPreviewWellFormed } from './helpers/ui-gallery-checks'
import { startUiGalleryServer, type UiGalleryServer } from './helpers/ui-gallery-server'

/**
 * UI gallery captures and interaction checks. The gallery is built and
 * previewed by helpers/ui-gallery-server.ts, so this file runs under a
 * bare `@stablyai/playwright-test` config from the repo root (ordinary
 * browser fixture, no Electron setup). Screenshots are only written and
 * attached, never compared here; CI (`--output`) owns baseline gating.
 * Serial mode pins one worker so the Vite build happens exactly once.
 */
const KINDS = ['desktop', 'mobile'] as const
const THEMES = ['light', 'dark'] as const
const WIDTHS = ['regular', 'narrow'] as const
const STATES = ['populated', 'long', 'empty', 'loading', 'error', 'disconnected'] as const
type Kind = (typeof KINDS)[number]
type Theme = (typeof THEMES)[number]
type Width = (typeof WIDTHS)[number]
type State = (typeof STATES)[number]
type Combo = { kind: Kind; theme: Theme; width: Width; state: State }

const POPULATED: Combo[] = []
for (const kind of KINDS) {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      POPULATED.push({ kind, theme, width, state: 'populated' })
    }
  }
}

// Representative non-populated combinations: every state appears on the
// desktop preview and on the phone preview, both themes occur across the
// set, and narrow width is included for long, error and disconnected.
const OTHER: readonly (readonly [Kind, Theme, Width, State])[] = [
  ['desktop', 'light', 'regular', 'long'],
  ['desktop', 'dark', 'narrow', 'long'],
  ['mobile', 'light', 'regular', 'long'],
  ['mobile', 'dark', 'narrow', 'long'],
  ['desktop', 'dark', 'regular', 'empty'],
  ['mobile', 'light', 'narrow', 'empty'],
  ['desktop', 'light', 'regular', 'loading'],
  ['mobile', 'dark', 'regular', 'loading'],
  ['desktop', 'dark', 'narrow', 'error'],
  ['mobile', 'light', 'regular', 'error'],
  ['desktop', 'light', 'narrow', 'disconnected'],
  ['mobile', 'dark', 'narrow', 'disconnected']
]
const COMBOS: Combo[] = [...POPULATED]
for (const [kind, theme, width, state] of OTHER) {
  COMBOS.push({ kind, theme, width, state })
}

function stemFor(combo: Combo): string {
  return `gallery-${combo.kind}-${combo.theme}-${combo.width}-${combo.state}`
}

let server: UiGalleryServer

function galleryUrl(params: Omit<Combo, 'kind'>): string {
  return `${server.baseUrl}/?theme=${params.theme}&width=${params.width}&state=${params.state}`
}

async function openGallery(
  page: Page,
  params: Omit<Combo, 'kind'>
): Promise<{ desktop: Locator; mobile: Locator }> {
  await page.emulateMedia({ colorScheme: params.theme, reducedMotion: 'reduce' })
  await page.goto(galleryUrl(params), { waitUntil: 'domcontentloaded' })
  const desktop = page.locator('[data-preview="desktop"]')
  const mobile = page.locator('[data-preview="mobile"]')
  await expect(desktop).toBeVisible()
  await expect(mobile).toBeVisible()
  return { desktop, mobile }
}

async function tabUntilFocused(page: Page, locator: Locator): Promise<void> {
  for (let press = 0; press < 120; press++) {
    if (await locator.evaluate((element) => document.activeElement === element)) {
      return
    }
    await page.keyboard.press('Tab')
  }
  await expect(locator).toBeFocused()
}

test.describe.configure({ mode: 'serial' })
test.describe('UI gallery', () => {
  test.beforeAll(async () => {
    server = await startUiGalleryServer()
  })
  test.afterAll(async () => {
    await server?.stop()
  })

  for (const combo of COMBOS) {
    test(`captures ${stemFor(combo)}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1680, height: 1050 })
      const { desktop, mobile } = await openGallery(page, combo)
      const preview = combo.kind === 'desktop' ? desktop : mobile
      await assertPreviewWellFormed(page, preview)
      const screenshotPath = testInfo.outputPath('appearance-screenshots', `${stemFor(combo)}.png`)
      await preview.screenshot({ path: screenshotPath, animations: 'disabled', caret: 'hide' })
      await testInfo.attach(stemFor(combo), { path: screenshotPath, contentType: 'image/png' })
    })
  }

  test('deep link drives the labelled Theme, Width and Content controls, theme, width and narrow-host stacking', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1680, height: 1050 })
    const { desktop } = await openGallery(page, {
      theme: 'light',
      width: 'regular',
      state: 'populated'
    })
    await expect(page.getByRole('heading', { name: 'UI gallery' })).toBeVisible()
    for (const label of ['Theme', 'Width', 'Content']) {
      await expect(page.getByLabel(label, { exact: true })).toBeVisible()
    }
    await expect(page.getByLabel('Theme', { exact: true })).toHaveValue('light')
    await expect(page.getByLabel('Content', { exact: true })).toHaveValue('populated')
    const backgroundOf = (locator: Locator): Promise<string> =>
      locator.evaluate((element) => {
        for (let node: Element | null = element; node !== null; node = node.parentElement) {
          const color = getComputedStyle(node).backgroundColor
          if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') {
            return color
          }
        }
        return ''
      })
    const regularBox = await desktop.boundingBox()
    const lightBackground = await backgroundOf(desktop)
    await openGallery(page, { theme: 'dark', width: 'regular', state: 'populated' })
    await expect(page.getByLabel('Theme', { exact: true })).toHaveValue('dark')
    expect(
      await backgroundOf(desktop),
      'theme=dark deep link did not repaint the desktop preview'
    ).not.toBe(lightBackground)
    await openGallery(page, { theme: 'dark', width: 'narrow', state: 'populated' })
    const narrowBox = await desktop.boundingBox()
    expect(
      narrowBox?.width,
      'width=narrow deep link did not shrink the desktop preview'
    ).toBeLessThan(regularBox?.width ?? 0)

    await page.setViewportSize({ width: 390, height: 844 })
    const stacked = await openGallery(page, {
      theme: 'light',
      width: 'regular',
      state: 'populated'
    })
    const desktopBox = await stacked.desktop.boundingBox()
    const mobileBox = await stacked.mobile.boundingBox()
    expect(
      mobileBox?.y,
      'phone preview is not stacked below the desktop preview on a narrow host'
    ).toBeGreaterThanOrEqual((desktopBox?.y ?? 0) + (desktopBox?.height ?? 0) - 1)
    await assertPreviewWellFormed(page, stacked.mobile)
    const approval = stacked.mobile.getByRole('button', { name: 'Run setup once' })
    await page.keyboard.press('End')
    await expect(approval).toBeInViewport()
    await approval.press('Enter')
    await expect(stacked.mobile.getByText('Preview choice: run once.')).toBeVisible()
  })

  test('loading state shows busy regions in both previews instead of populated content', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1680, height: 1050 })
    const { desktop, mobile } = await openGallery(page, {
      theme: 'light',
      width: 'regular',
      state: 'loading'
    })
    await expect(desktop.locator('[aria-busy="true"]').first()).toBeVisible()
    await expect(mobile.getByText(/loading workspaces/i).first()).toBeVisible()
    await expect(desktop.locator('[data-slot="searchable-picker-trigger"]')).toBeVisible()
  })

  test('keyboard: desktop Choose workspace picker focus, search, selection and Escape', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1680, height: 1050 })
    const { desktop } = await openGallery(page, {
      theme: 'light',
      width: 'regular',
      state: 'populated'
    })
    const trigger = desktop.locator('[data-slot="searchable-picker-trigger"]')
    await expect(trigger).toBeVisible()
    await expect(trigger).toHaveAttribute('aria-label', 'Choose workspace')
    await tabUntilFocused(page, trigger)
    await expect(trigger).toBeFocused()

    const content = page.locator('[data-slot="searchable-picker-content"]')
    const search = content.locator('input').first()
    const options = content.locator('[role="option"]:visible')
    const selected = content.locator('[role="option"][data-selected="true"]:visible')

    await page.keyboard.press('Enter')
    await expect(search).toBeVisible()
    await expect(search).toHaveAttribute('aria-label', 'Search workspaces')
    await expect(search).toBeFocused()
    await expect(options.first()).toBeVisible()
    expect(
      await options.count(),
      'expected more than one workspace option in the opened picker'
    ).toBeGreaterThan(1)

    await expect(selected).toBeVisible()
    const beforeText = ((await selected.textContent()) ?? '').trim().replace(/\s+/g, ' ')
    await page.keyboard.press('ArrowDown')
    await expect(selected).not.toHaveText(beforeText)
    const highlightedText = ((await selected.textContent()) ?? '').trim().replace(/\s+/g, ' ')
    await page.keyboard.press('Enter')
    await expect(content).toHaveCount(0)
    await expect(trigger).toBeFocused()
    const triggerText = ((await trigger.textContent()) ?? '').trim().replace(/\s+/g, ' ')
    expect(
      triggerText.length > 0 && highlightedText.startsWith(triggerText),
      `expected trigger to show the highlighted option "${highlightedText}", but it shows "${triggerText}"`
    ).toBe(true)

    await page.keyboard.press('Enter')
    await expect(search).toBeVisible()
    await expect(search).toBeFocused()
    await search.fill('zzzqqq-no-match')
    await expect(options).toHaveCount(0)
    await expect(content.getByText('No workspaces found.')).toBeVisible()
    await search.clear()
    await expect(options.first()).toBeVisible()
    await expect(selected).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(content).toHaveCount(0)
    await expect(trigger).toBeFocused()
  })
})
