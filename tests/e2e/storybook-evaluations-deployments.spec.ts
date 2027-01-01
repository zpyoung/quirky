import { expect, type Page } from '@stablyai/playwright-test'
import {
  createEvaluationCaseCommands,
  evaluationDecisionDestinations
} from '../../config/storybook/Plugins/Evaluations-cases'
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

/** A story's answer fits one page. This answers one read with more rows, a page at a time, as the worker does. */
async function answerByPage(
  page: Page,
  read: { command: string; view: string; field: string; rows: readonly unknown[]; result: object },
  pageSize: number
): Promise<void> {
  await page.addInitScript(
    ({ command, view, field, rows, result, pageSize }) => {
      window.addEventListener('message', (event) => {
        const { action, params, requestId } = Object(event.data)
        const { id, args } = Object(params)
        if (action !== 'commands.invoke' || id !== command || args?.view !== view) {
          return
        }
        event.stopImmediatePropagation()
        const offset = Number(args.offset ?? 0)
        const shown = { [field]: rows.slice(offset, offset + pageSize), offset, pageSize }
        document.querySelector('iframe')?.contentWindow?.postMessage(
          {
            type: 'quirky-panel-action-result',
            requestId,
            ok: true,
            value: { result: { ...result, ...shown } }
          },
          '*'
        )
      })
    },
    { ...read, pageSize }
  )
}

const fillDeployment = (page: Page, nameOf: (index: number) => string) =>
  answerByPage(
    page,
    {
      command: 'deployments.read',
      view: 'deployment',
      field: 'assignments',
      rows: Array.from({ length: COUNT }, (_, index) => ({
        unitId: nameOf(index + 1),
        arm: 'shadow',
        outcome: index % 3 === 0 ? null : { kind: 'agree', afterRollback: false }
      })),
      result: {
        deploymentId: 'deployment-artifacts',
        name: 'Artifact-first shadow rollout',
        phase: 'shadow',
        isCandidateSelected: false,
        isQualified: false,
        qualified: null,
        spentKnownMicros: 220_000,
        unknownOutcomes: 0,
        blockers: [],
        assignmentCount: COUNT,
        verdicts: [],
        events: [
          { type: 'created', at: Date.UTC(2026, 11, 15, 15), by: 'Desktop app', subject: null }
        ]
      }
    },
    PAGE_SIZE
  )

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
  const answer = createEvaluationCaseCommands(
    false,
    false,
    null
  )('frontiers.read', {
    view: 'frontier',
    frontierId: evaluationDecisionDestinations.frontier.replace('tradeoff:', '')
  })
  const { rows, ...result } = Object(Object(Object(answer).value).result)
  await answerByPage(
    page,
    {
      command: 'frontiers.read',
      view: 'frontier',
      field: 'rows',
      rows: [...rows, ...rows],
      result: { ...result, rowCount: rows.length * 2 }
    },
    rows.length
  )
  await page.setViewportSize({ width: WIDTHS.regular, height: 900 })
  await openStoryPage(page, storybookOrigin, 'plugins-evaluations--tradeoff-detail', {
    theme: 'light'
  })
  const next = panelOf(page).getByRole('button', { name: 'Next', exact: true })
  await expect(next).toBeVisible({ timeout: 30_000 })
  await next.evaluate((element) => element.scrollIntoView({ block: 'end' }))
  await captureStory(page, page, testInfo, 'tradeoff-pages-reference')
})
