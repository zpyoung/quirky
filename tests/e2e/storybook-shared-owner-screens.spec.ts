import { expect, type Locator, type Page } from '@stablyai/playwright-test'
import { captureStory, openStoryPage, STORY_THEMES } from './helpers/story-page-capture'
import { test } from './helpers/storybook-server'

test.use({ channel: 'chrome', headless: true, reducedMotion: 'reduce' })
test.describe.configure({ timeout: 240_000 })

type Screen = {
  prefix: string
  story: string
  /** The frame that holds the screen, for a plugin page or the phone. */
  frame?: string
  workspace?: string
  widths: { regular: number; narrow: number }
  ready: string
  long: string
}

const LONG_WORKSPACE = 'Review the release checklist with the European and regional support teams'
const DESKTOP = { regular: 1280, narrow: 640 }

const SCREENS: readonly Screen[] = [
  {
    prefix: 'automations-list',
    story: 'automation-automations--list',
    widths: DESKTOP,
    ready: 'Nightly repo audit',
    long: 'Nightly dependency and release readiness audit for the desktop workspace'
  },
  {
    prefix: 'workspace-create',
    story: 'workspaces-create--folder-project',
    workspace: 'folder',
    widths: DESKTOP,
    ready: 'Create Workspace',
    long: 'Create Workspace'
  },
  {
    prefix: 'pipelines-library',
    story: 'plugins-pipelines-panel--library',
    frame: 'iframe[title="Pipelines"]',
    widths: DESKTOP,
    ready: 'Release readiness (r3)',
    long: 'Atlas release readiness and cross-team migration review for the December maintenance window'
  },
  {
    prefix: 'project-resources-library',
    story: 'plugins-project-resources--library',
    frame: 'iframe[title="Project Resources"]',
    widths: DESKTOP,
    ready: 'Observatory release guide',
    long: 'Release readiness and handoff guide for the Observatory ingestion and reporting teams'
  },
  {
    prefix: 'mobile-workspaces',
    story: 'mobile-workspaces--phone',
    frame: 'iframe[title="Quirky mobile: home"]',
    workspace: 'folder',
    widths: { regular: 390, narrow: 320 },
    ready: 'Mobile workspace',
    long: 'Mobile workspace for accessibility and responsive layout verification'
  }
]

async function openScreen(
  page: Page,
  origin: string,
  { story, frame, workspace = 'worktree', ready, long }: Screen,
  theme: string,
  isLong: boolean
): Promise<Locator> {
  await openStoryPage(page, origin, story, {
    theme,
    workspace,
    content: isLong ? 'longNames' : 'normal'
  })
  const body = frame ? page.frameLocator(frame).locator('body') : page.locator('body')
  await expect(body.getByText(isLong ? long : ready).first()).toBeVisible({ timeout: 30_000 })
  return body
}

for (const screen of SCREENS) {
  test(`the ${screen.prefix} screen in both themes and widths`, async ({
    page,
    storybookOrigin
  }, testInfo) => {
    for (const [width, pixels] of Object.entries(screen.widths)) {
      await page.setViewportSize({ width: pixels, height: 900 })
      for (const theme of STORY_THEMES) {
        for (const state of ['populated', 'long']) {
          const isLong = state === 'long'
          const body = await openScreen(page, storybookOrigin, screen, theme, isLong)
          if (isLong && screen.prefix === 'workspace-create') {
            await body.locator('input[data-workspace-name-input]').fill(LONG_WORKSPACE)
            await page.keyboard.press('Tab')
          }
          await captureStory(page, page, testInfo, `${screen.prefix}-${theme}-${width}-${state}`)
        }
      }
    }
  })
}

test('the keyboard opens an automation from the filtered list', async ({
  page,
  storybookOrigin
}) => {
  await page.setViewportSize({ width: DESKTOP.regular, height: 900 })
  const body = await openScreen(page, storybookOrigin, SCREENS[0], 'light', false)
  await body.getByRole('textbox', { name: 'Search automations' }).fill('release')
  await expect(body.getByText('Nightly repo audit')).toHaveCount(0)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(body.getByRole('heading', { name: 'Prepare release notes' })).toBeVisible()
})
