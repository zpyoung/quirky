import { expect, type Locator, type Page } from '@stablyai/playwright-test'
import { paletteForScheme } from '../../mobile/src/theme/mobile-theme'
import { test } from './helpers/storybook-server'
import { assertPreviewWellFormed } from './helpers/ui-gallery-checks'

test.use({
  channel: 'chrome',
  headless: true,
  viewport: { width: 1680, height: 1050 },
  reducedMotion: 'reduce'
})
test.describe.configure({ timeout: 240_000 })

const KINDS = ['desktop', 'mobile'] as const
type Kind = (typeof KINDS)[number]
type Theme = 'light' | 'dark'
type Width = 'regular' | 'narrow'
type State = 'populated' | 'long' | 'empty' | 'loading' | 'error' | 'disconnected'
type GalleryParams = { theme: Theme; width: Width; state: State }

const POPULATED = { theme: 'light', width: 'regular', state: 'populated' } as const

const STATE_BODY = {
  desktop: {
    populated: 'Check desktop layout',
    long: 'Review workspace with an unusually long name for narrow panels',
    empty: 'No workspaces yet',
    loading: 'Loading workspaces…',
    error: 'Could not refresh workspaces.',
    disconnected: 'Disconnected. Showing the last known agent states.'
  },
  mobile: {
    populated: 'Gallery shell',
    long: "quirky's setup script changed",
    empty: 'No workspaces yet. Create one to get started.',
    loading: 'Loading workspaces…',
    error: "Couldn't load your workspaces.",
    disconnected: 'Disconnected. Showing the last known activity.'
  }
} satisfies Record<Kind, Record<State, string>>

async function expectPhoneTheme(phone: Locator, theme: Theme): Promise<void> {
  const { textPrimary } = paletteForScheme(theme)
  const rgb = [1, 3, 5].map((index) => Number.parseInt(textPrimary.slice(index, index + 2), 16))
  await expect(phone.getByText('Quirky', { exact: true })).toHaveCSS(
    'color',
    `rgb(${rgb.join(', ')})`
  )
}

// Both previews are on each story page. Capture both when the approved matrix calls
// for them; don't reload the iframe just to capture the other preview.
const CAPTURES: readonly (readonly [State, Theme, Width, readonly Kind[]])[] = [
  ['populated', 'light', 'regular', KINDS],
  ['populated', 'light', 'narrow', KINDS],
  ['populated', 'dark', 'regular', KINDS],
  ['populated', 'dark', 'narrow', KINDS],
  ['long', 'light', 'regular', KINDS],
  ['long', 'dark', 'narrow', KINDS],
  ['empty', 'dark', 'regular', ['desktop']],
  ['empty', 'light', 'narrow', ['mobile']],
  ['loading', 'light', 'regular', ['desktop']],
  ['loading', 'dark', 'regular', ['mobile']],
  ['error', 'dark', 'narrow', ['desktop']],
  ['error', 'light', 'regular', ['mobile']],
  ['disconnected', 'light', 'narrow', ['desktop']],
  ['disconnected', 'dark', 'narrow', ['mobile']]
]

async function openGallery(page: Page, origin: string, params: GalleryParams) {
  const url = new URL('/iframe.html', origin)
  const story = params.state === 'error' ? 'error-state' : params.state
  url.searchParams.set('id', `controls-gallery--${story}`)
  url.searchParams.set('viewMode', 'story')
  // Storybook's embed mode leaves the story interactive without auto-running its play function.
  url.searchParams.set('embed', 'true')
  url.searchParams.set('globals', `theme:${params.theme}`)
  url.searchParams.set('args', `width:${params.width}`)
  await page.goto(url.href, { waitUntil: 'domcontentloaded' })

  const desktop = page.locator('[data-preview="desktop"]')
  const mobile = page.locator('[data-preview="mobile"]')
  for (const preview of [desktop, mobile]) {
    await expect(preview).toBeVisible({ timeout: 30_000 })
    await expect(preview).toHaveAttribute('data-theme', params.theme)
    await expect(preview).toHaveAttribute('data-width', params.width)
    await expect(preview).toHaveAttribute('data-state', params.state)
  }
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

// Keep all captures and interaction evidence on one server fixture. CI gathers
// the named PNGs from the test output and compares them outside Playwright.
test('Storybook gallery captures, responsive previews and keyboard interactions', async ({
  page,
  storybookOrigin
}, testInfo) => {
  // Fit the complete phone column without moving the viewport between the two captures.
  await page.setViewportSize({ width: 1680, height: 2600 })
  for (const [state, theme, width, kinds] of CAPTURES) {
    await test.step(`${state} · ${theme} · ${width}`, async () => {
      const previews = await openGallery(page, storybookOrigin, { state, theme, width })
      await page.evaluate(async () => {
        await document.fonts.ready
        await new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done()))
        )
      })
      await expect(previews.desktop).toHaveCSS('width', width === 'narrow' ? '440px' : '880px')
      await expect(previews.mobile).toHaveCSS('width', width === 'narrow' ? '320px' : '360px')
      for (const kind of kinds) {
        const name = `gallery-${kind}-${theme}-${width}-${state}`
        await test.step(`captures ${name}`, async () => {
          const preview = previews[kind]
          const body =
            kind === 'desktop' && state === 'long'
              ? preview.getByRole('list', { name: 'Workspaces' })
              : preview
          await expect(body.getByText(STATE_BODY[kind][state], { exact: true })).toBeVisible()
          if (state === 'populated') {
            // Some non-default states still render the populated agent rows alongside their notice.
            const { long, empty, loading, error, disconnected } = STATE_BODY[kind]
            for (const other of [long, empty, loading, error, disconnected]) {
              await expect(preview.getByText(other, { exact: true })).toBeHidden()
            }
          }
          if (kind === 'mobile') {
            await expectPhoneTheme(preview, theme)
            if (state === 'empty') {
              await expect(preview.getByRole('button', { name: 'Create workspace' })).toBeVisible()
              await expect(preview.getByText('Trust approval', { exact: true })).toBeHidden()
              await expect(preview.getByText('Remove workspace?', { exact: true })).toBeHidden()
            }
          }
          await assertPreviewWellFormed(page, preview)
          const screenshotPath = testInfo.outputPath('appearance-screenshots', `${name}.png`)
          await preview.screenshot({ path: screenshotPath, animations: 'disabled', caret: 'hide' })
          await testInfo.attach(name, { path: screenshotPath, contentType: 'image/png' })
        })
      }
    })
  }

  await test.step('deep links drive theme and width; desktop and phone stack on a narrow host', async () => {
    const { desktop, mobile } = await openGallery(page, storybookOrigin, POPULATED)
    await expect(page.getByRole('heading', { name: 'UI gallery' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Desktop preview' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Mobile preview' })).toBeVisible()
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
    const phoneBox = await mobile.boundingBox()
    expect(
      phoneBox?.x,
      'phone preview should be alongside desktop at wide viewport'
    ).toBeGreaterThan((regularBox?.x ?? 0) + (regularBox?.width ?? 0))
    const lightBackground = await backgroundOf(desktop)
    await expectPhoneTheme(mobile, 'light')
    await openGallery(page, storybookOrigin, { ...POPULATED, theme: 'dark' })
    await expect
      .poll(() => backgroundOf(desktop), {
        message: 'dark link should repaint the desktop preview'
      })
      .not.toBe(lightBackground)
    await expectPhoneTheme(mobile, 'dark')

    await page.setViewportSize({ width: 390, height: 844 })
    const stacked = await openGallery(page, storybookOrigin, { ...POPULATED, width: 'narrow' })
    await expect(stacked.mobile).toHaveCSS('width', '320px')
    const desktopBox = await stacked.desktop.boundingBox()
    const mobileBox = await stacked.mobile.boundingBox()
    expect(
      mobileBox?.y,
      'phone preview is not stacked below the desktop preview on a narrow host'
    ).toBeGreaterThanOrEqual((desktopBox?.y ?? 0) + (desktopBox?.height ?? 0) - 1)
    await assertPreviewWellFormed(page, stacked.mobile)
    const version = stacked.mobile.getByRole('button', { name: /Run and trust this version/ })
    const repository = stacked.mobile.getByRole('button', { name: /Trust this repository and run/ })
    await expect(version.getByText('Ask again if these commands change.')).toBeVisible()
    await expect(
      repository.getByText(
        'Trust setup, archive, and other commands from this repository, including future changes.'
      )
    ).toBeVisible()
    await page.keyboard.press('End')
    await expect(version).toBeInViewport()
    await tabUntilFocused(page, version)
    await page.keyboard.press('Enter')
    await expect(
      stacked.mobile.getByText('Preview choice: trust this setup version.')
    ).toBeVisible()
    await tabUntilFocused(page, repository)
    await page.keyboard.press('Enter')
    await expect(
      stacked.mobile.getByText('Preview choice: trust all repository hooks.')
    ).toBeVisible()
  })

  await test.step('loading state shows busy regions instead of populated content', async () => {
    await page.setViewportSize({ width: 1680, height: 1050 })
    const { desktop, mobile } = await openGallery(page, storybookOrigin, {
      ...POPULATED,
      state: 'loading'
    })
    await expect(desktop.locator('[aria-busy="true"]').first()).toBeVisible()
    await expect(mobile.getByText(/loading workspaces/i).first()).toBeVisible()
    await expect(desktop.locator('[data-slot="searchable-picker-trigger"]')).toBeVisible()
  })

  await test.step('keyboard: desktop Choose workspace picker focus, search, selection and Escape', async () => {
    const { desktop } = await openGallery(page, storybookOrigin, POPULATED)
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
    await expect(search).toHaveAccessibleName('Search workspaces')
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
    await page.keyboard.type('zzzqqq-no-match')
    await expect(options).toHaveCount(0)
    await expect(content.getByText('No workspaces found.')).toBeVisible()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await expect(options.first()).toBeVisible()
    await expect(selected).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(content).toHaveCount(0)
    await expect(trigger).toBeFocused()

    // Create two rows with identical labels and descriptions through the preview UI.
    const duplicate = 'Shared workspace name'
    const create = desktop.getByRole('button', { name: 'New workspace', exact: true })
    for (let index = 0; index < 2; index++) {
      await create.click()
      await desktop.getByRole('textbox', { name: 'Workspace name' }).fill(duplicate)
      await desktop.getByRole('button', { name: 'Save preferences' }).click()
    }
    const duplicateRows = desktop
      .getByRole('list', { name: 'Workspaces' })
      .getByRole('button', { name: duplicate, exact: true })
    await expect(duplicateRows).toHaveCount(2)
    await expect(duplicateRows.last()).toHaveAttribute('aria-current', 'true')

    await tabUntilFocused(page, trigger)
    await page.keyboard.press('Enter')
    await expect(search).toBeFocused()
    await page.keyboard.type(duplicate)
    await expect(options).toHaveCount(2)
    await expect(options.first()).toHaveAttribute('aria-selected', 'true')
    await expect(options.last()).toHaveAttribute('aria-selected', 'false')
    await page.keyboard.press('Enter')
    await expect(content).toHaveCount(0)
    await expect(duplicateRows.first()).toHaveAttribute('aria-current', 'true')
    await expect(trigger).toBeFocused()

    await page.keyboard.press('Enter')
    await expect(search).toBeFocused()
    await page.keyboard.type(duplicate)
    await expect(options.first()).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowDown')
    await expect(options.last()).toHaveAttribute('aria-selected', 'true')
    await expect(options.first()).toHaveAttribute('aria-selected', 'false')
    await page.keyboard.press('Enter')
    await expect(content).toHaveCount(0)
    await expect(duplicateRows.last()).toHaveAttribute('aria-current', 'true')
    await expect(trigger).toBeFocused()
  })
})
