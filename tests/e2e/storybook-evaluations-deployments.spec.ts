import { expect, type Page } from '@stablyai/playwright-test'
import { captureStory, openStoryPage, STORY_THEMES } from './helpers/story-page-capture'
import { test } from './helpers/storybook-server'

test.use({ channel: 'chrome', headless: true, reducedMotion: 'reduce' })
test.describe.configure({ timeout: 240_000 })

const PAGE_SIZE = 20
const COUNT = 45
const WIDTHS = { regular: 1280, narrow: 640 } as const

const shortName = (index: number) => `release-${200 + index}`
const longName = (index: number) =>
  `release-${200 + index}-payments-service-regression-after-the-regional-failover`

/** The story has one assignment. This answers for a deployment that needs three pages, as the worker does. */
async function fillDeployment(page: Page, nameOf: (index: number) => string): Promise<void> {
  const assignments = Array.from({ length: COUNT }, (_, index) => ({
    unitId: nameOf(index + 1),
    arm: 'shadow',
    outcome: index % 3 === 0 ? null : { kind: 'agree', afterRollback: false }
  }))
  await page.addInitScript(
    ({ assignments, pageSize }) => {
      window.addEventListener('message', (event) => {
        const { action, params, requestId } = Object(event.data)
        const { id, args } = Object(params)
        if (
          action !== 'commands.invoke' ||
          id !== 'deployments.read' ||
          args?.view !== 'deployment'
        ) {
          return
        }
        event.stopImmediatePropagation()
        const offset = Number(args.offset ?? 0)
        const result = {
          deploymentId: args.deploymentId,
          name: 'Artifact-first shadow rollout',
          phase: 'shadow',
          isCandidateSelected: false,
          isQualified: false,
          qualified: null,
          spentKnownMicros: 220_000,
          unknownOutcomes: 0,
          blockers: [],
          pageSize,
          assignments: assignments.slice(offset, offset + pageSize),
          assignmentCount: assignments.length,
          verdicts: [],
          events: [
            { type: 'created', at: Date.UTC(2026, 11, 15, 15), by: 'Desktop app', subject: null }
          ]
        }
        document
          .querySelector('iframe')
          ?.contentWindow?.postMessage(
            { type: 'quirky-panel-action-result', requestId, ok: true, value: { result } },
            '*'
          )
      })
    },
    { assignments, pageSize: PAGE_SIZE }
  )
}

const panelOf = (page: Page) => page.frameLocator('iframe[title="Evaluations"]')

async function openDeployment(page: Page, origin: string, theme: string, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await openStoryPage(page, origin, 'plugins-evaluations--deployment-detail', { theme })
  const panel = panelOf(page)
  await expect(panel.locator('html')).toHaveClass(theme)
  await expect(panel.getByRole('heading', { name: 'Artifact-first shadow rollout' })).toBeVisible({
    timeout: 30_000
  })
  return panel
}

for (const [state, nameOf] of [
  ['populated', shortName],
  ['long', longName]
] as const) {
  test(`a deployment with three pages of assignments (${state})`, async ({
    page,
    storybookOrigin
  }, testInfo) => {
    await fillDeployment(page, nameOf)
    for (const theme of STORY_THEMES) {
      for (const [width, pixels] of Object.entries(WIDTHS)) {
        const panel = await openDeployment(page, storybookOrigin, theme, pixels)
        await expect(panel.getByText(nameOf(PAGE_SIZE), { exact: true })).toBeVisible()
        await expect(panel.getByText(nameOf(PAGE_SIZE + 1), { exact: true })).toHaveCount(0)
        await panel
          .getByRole('region', { name: 'History', exact: true })
          .evaluate((element) => element.scrollIntoView({ block: 'end' }))
        await captureStory(
          page,
          page,
          testInfo,
          `evaluations-deployment-${theme}-${width}-${state}`
        )
      }
    }
  })
}

test('the keyboard leads back to the list of deployments', async ({ page, storybookOrigin }) => {
  await fillDeployment(page, shortName)
  const panel = await openDeployment(page, storybookOrigin, 'light', WIDTHS.regular)
  await panel.getByRole('button', { name: 'All deployments' }).focus()
  await page.keyboard.press('Enter')
  await expect(panel.getByRole('button', { name: 'Artifact-first shadow rollout' })).toBeVisible()
})

test('the keyboard turns to the assignments after the first page', async ({
  page,
  storybookOrigin
}, testInfo) => {
  await fillDeployment(page, shortName)
  const panel = await openDeployment(page, storybookOrigin, 'light', WIDTHS.regular)
  const next = panel.getByRole('button', { name: 'Next', exact: true })
  const previous = panel.getByRole('button', { name: 'Previous', exact: true })
  await expect(panel.getByText('Showing 1–20 of 45')).toBeVisible()
  await expect(previous).toHaveCount(0)
  await next.focus()
  await page.keyboard.press('Enter')
  await expect(panel.getByText('Showing 21–40 of 45')).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Artifact-first shadow rollout' })).toBeFocused()
  await next.focus()
  await page.keyboard.press('Enter')
  await expect(panel.getByText('Showing 41–45 of 45')).toBeVisible()
  await expect(panel.getByText(shortName(COUNT), { exact: true })).toBeVisible()
  await expect(next).toHaveCount(0)
  await previous.scrollIntoViewIfNeeded()
  await captureStory(page, page, testInfo, 'deployment-assignments-last-page')
  await previous.focus()
  await page.keyboard.press('Enter')
  await expect(panel.getByText('Showing 21–40 of 45')).toBeVisible()
})

test('the trade-offs, whose page buttons deployments reuse', async ({
  page,
  storybookOrigin
}, testInfo) => {
  // The story's trade-off fits one page. This leaves its rows as they are and says that more follow.
  await page.addInitScript(() => {
    window.addEventListener('message', (event) => {
      const result = Object(Object(Object(event.data).value).result)
      if (result.frontierId && Array.isArray(result.rows)) {
        result.pageSize = result.rows.length
        result.rowCount = result.rows.length * 2
      }
    })
  })
  await page.setViewportSize({ width: WIDTHS.regular, height: 900 })
  await openStoryPage(page, storybookOrigin, 'plugins-evaluations--tradeoff-detail', {
    theme: 'light'
  })
  const next = panelOf(page).getByRole('button', { name: 'Next', exact: true })
  await expect(next).toBeVisible({ timeout: 30_000 })
  await next.evaluate((element) => element.scrollIntoView({ block: 'end' }))
  await captureStory(page, page, testInfo, 'tradeoff-pages-reference')
})
