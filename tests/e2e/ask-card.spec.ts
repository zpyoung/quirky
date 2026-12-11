import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import { RuntimeClient } from '../../src/cli/runtime-client'
import type { AskEnvelope } from '../../src/shared/fork-ask-question-tool/ask-answer-envelope'
import type {
  AskQuestion,
  AskRegistryEvent
} from '../../src/shared/fork-ask-question-tool/ask-question-schema'
import type { RuntimeTerminalResolvePane } from '../../src/shared/runtime-terminal-contracts'
import { makePaneKey } from '../../src/shared/stable-pane-id'
import { getRepoIdFromWorktreeId } from '../../src/shared/worktree/id'
import { test as base, expect } from './helpers/quirky-app'
import { getActiveTabId, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForActivePaneHookDescriptor, waitForPaneIdentitySnapshot } from './helpers/terminal'

const execFileAsync = promisify(execFile)

type AskOrigin = { paneKey: string; worktreeId: string }

const test = base.extend<{ owner: RuntimeClient }>({
  owner: async ({ electronApp }, use) => {
    const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    await use(new RuntimeClient(profile, 20_000, null, null))
  }
})

async function setupAskPane(page: Page): Promise<AskOrigin> {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  return waitForActivePaneHookDescriptor(page, 30_000)
}

test.afterEach(async ({ electronApp, quirkyPage }) => {
  const window = await electronApp.browserWindow(quirkyPage)
  expect(await window.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([false, false])
})

async function openNeedsYou(page: Page): Promise<void> {
  const panel = page.getByTestId('needs-you-panel').locator('[data-needs-you-list]')
  if (!(await panel.isVisible())) {
    await page.locator('[data-rail-tool="needs-you"]').click()
  }
  await expect(panel).toBeVisible()
}

function askRow(page: Page, question: string) {
  return page
    .getByTestId('needs-you-panel')
    .locator('[data-needs-you-row]')
    .filter({
      has: page.getByRole('button', { name: question, exact: true })
    })
}

async function expandAsk(page: Page, question: string): Promise<void> {
  await askRow(page, question).getByRole('button', { name: question, exact: true }).click()
  await expect(askRow(page, question).getByRole('textbox', { name: question })).toBeVisible()
}

async function snapshot(owner: RuntimeClient): Promise<AskRegistryEvent[]> {
  return (await owner.call<{ asks: AskRegistryEvent[] }>('ask.snapshot', {})).result.asks
}

async function registerAsk(
  owner: RuntimeClient,
  origin: AskOrigin,
  questions: AskQuestion[]
): Promise<string> {
  // Resolve this pane, never whichever terminal happens to be active when the owner handles the RPC.
  let terminalHandle: string | undefined
  await expect(async () => {
    const {
      result: { terminal }
    } = await owner.call<{ terminal: RuntimeTerminalResolvePane }>('terminal.resolvePane', origin)
    expect(terminal).toMatchObject({ connected: true, worktreeId: origin.worktreeId })
    terminalHandle = terminal.handle
  }).toPass({ timeout: 15_000 })
  if (terminalHandle === undefined) {
    throw new Error(`Owner did not resolve ${origin.paneKey}`)
  }

  const requestId = randomUUID()
  let askId: string | undefined
  await expect
    .poll(
      async () => {
        const { result } = await owner.call<{ askId?: string; status: string }>('ask.register', {
          ...origin,
          terminalHandle,
          requestId,
          spec: { questions },
          cwd: '/'
        })
        askId = result.askId
        return result
      },
      { timeout: 15_000 }
    )
    .toMatchObject({ askId: expect.stringMatching(/^ask_/) })
  if (!askId) {
    throw new Error('Owner did not register the ask')
  }
  expect(await snapshot(owner)).toContainEqual(
    expect.objectContaining({ askId, ...origin, origin: 'cli' })
  )
  return askId
}

function registerTextAsk(
  owner: RuntimeClient,
  origin: AskOrigin,
  id: string,
  question: string
): Promise<string> {
  return registerAsk(owner, origin, [{ id, type: 'text', question }])
}

async function waitForAsk(
  owner: RuntimeClient,
  askId: string,
  chunkMs: number
): Promise<AskEnvelope> {
  return (await owner.call<AskEnvelope>('ask.wait', { askId, chunkMs })).result
}

async function readPersistedDraft(
  owner: RuntimeClient,
  askId: string,
  questionId: string
): Promise<string | undefined> {
  return (await snapshot(owner)).find((ask) => ask.askId === askId)?.partial?.[questionId]?.draft
}

test.describe('Ask card', () => {
  test('answering resolves the owner wait and removes the card', async ({ quirkyPage, owner }) => {
    const origin = await setupAskPane(quirkyPage)
    const questionId = 'q1'
    const question = 'What should the synthetic release notes say?'
    const answerText = 'Keep the synthetic release small.'

    const askId = await registerTextAsk(owner, origin, questionId, question)
    expect(await waitForAsk(owner, askId, 1)).toMatchObject({ askId, status: 'pending' })
    await openNeedsYou(quirkyPage)
    await expandAsk(quirkyPage, question)
    const row = askRow(quirkyPage, question)
    await row.getByRole('textbox', { name: question }).fill(answerText)
    await row.getByRole('button', { name: 'Submit', exact: true }).click()

    expect(await waitForAsk(owner, askId, 5000)).toMatchObject({
      askId,
      status: 'answered',
      answers: { [questionId]: { value: answerText, source: 'input' } },
      skipped: []
    })
    await expect(row).toHaveCount(0, { timeout: 10_000 })
  })

  test('restores the owner draft after a real renderer reload', async ({ quirkyPage, owner }) => {
    const origin = await setupAskPane(quirkyPage)
    const questionId = 'q1'
    const question = 'Which branch should this fixture use?'
    const draftText = 'synthetic/pending'

    const askId = await registerTextAsk(owner, origin, questionId, question)
    await openNeedsYou(quirkyPage)
    await expandAsk(quirkyPage, question)
    const row = askRow(quirkyPage, question)
    const field = row.getByRole('textbox', { name: question })
    await field.fill(draftText)
    await expect.poll(() => readPersistedDraft(owner, askId, questionId)).toBe(draftText)

    await quirkyPage.reload()
    await waitForSessionReady(quirkyPage)
    await openNeedsYou(quirkyPage)
    await expandAsk(quirkyPage, question)
    await expect(field).toHaveValue(draftText)
    await row.getByRole('button', { name: 'Submit', exact: true }).click()
    expect(await waitForAsk(owner, askId, 5000)).toMatchObject({
      askId,
      status: 'answered',
      answers: { [questionId]: { value: draftText, source: 'input' } }
    })
  })

  test('settling the visible ask promotes the next one on that pane', async ({
    quirkyPage,
    owner
  }) => {
    const origin = await setupAskPane(quirkyPage)
    const first = 'Should the fixture retire the old stack?'
    const second = 'Which synthetic region goes first?'
    const firstAskId = await registerTextAsk(owner, origin, 'q1', first)
    const secondAskId = await registerTextAsk(owner, origin, 'q2', second)

    await openNeedsYou(quirkyPage)
    await expandAsk(quirkyPage, first)
    await expect(askRow(quirkyPage, second)).toHaveCount(0)
    await askRow(quirkyPage, first).getByRole('textbox', { name: first }).fill('Yes')
    await askRow(quirkyPage, first).getByRole('button', { name: 'Submit', exact: true }).click()

    expect(await waitForAsk(owner, firstAskId, 5000)).toMatchObject({
      askId: firstAskId,
      status: 'answered',
      answers: { q1: { value: 'Yes', source: 'input' } }
    })
    await expect(askRow(quirkyPage, second)).toBeVisible({ timeout: 15_000 })
    await expect(askRow(quirkyPage, first)).toHaveCount(0)
    expect(await waitForAsk(owner, secondAskId, 1)).toMatchObject({
      askId: secondAskId,
      status: 'pending'
    })
    await owner.call('ask.cancel', { askId: secondAskId })
  })

  test('expanding an ask leaves the current tab alone; Go to source selects the exact leaf', async ({
    quirkyPage: page,
    owner,
    electronApp
  }, testInfo) => {
    const { worktreeId } = await setupAskPane(page)
    await page.getByRole('button', { name: 'Split Terminal Right', exact: true }).click()
    const {
      tabId,
      panes: [left, right]
    } = await waitForPaneIdentitySnapshot(page, 2)
    if (!left || !right) {
      throw new Error('Expected two live leaves in the ask terminal')
    }
    const leftQuestion = 'What should the left fixture terminal use?'
    const rightQuestion = 'What should the right fixture terminal use?'
    const longProject = 'ObservatoireDesDéploiementsInternationauxEtDesServicesDeConfiance'
    const leftId = await registerTextAsk(
      owner,
      { worktreeId, paneKey: makePaneKey(tabId, left.leafId) },
      'choice',
      leftQuestion
    )
    await owner.call('repo.update', {
      repo: `id:${getRepoIdFromWorktreeId(worktreeId)}`,
      updates: { displayName: longProject }
    })
    const rightId = await registerTextAsk(
      owner,
      { worktreeId, paneKey: makePaneKey(tabId, right.leafId) },
      'choice',
      rightQuestion
    )

    await page.getByRole('button', { name: 'New tab', exact: true }).click()
    await page.getByRole('menuitem', { name: /^New Terminal\b/ }).click()
    await expect.poll(() => getActiveTabId(page)).not.toBe(tabId)
    const { tabId: otherTabId } = await waitForPaneIdentitySnapshot(page, 1)
    expect(otherTabId).not.toBe(tabId)
    const tab = (id: string) =>
      page.getByTestId('sortable-tab').and(page.locator(`[data-tab-id="${id}"]`))
    await expect(tab(otherTabId)).toHaveAttribute('data-active', 'true')
    await openNeedsYou(page)
    await expandAsk(page, leftQuestion)
    await expect(tab(otherTabId)).toHaveAttribute('data-active', 'true')
    await expect(askRow(page, rightQuestion)).toBeVisible()
    const resize = page.getByRole('separator', { name: 'Resize left column', exact: true })
    const defaultWidth = Number(await resize.getAttribute('aria-valuenow'))
    const minimumWidth = Number(await resize.getAttribute('aria-valuemin'))
    expect(defaultWidth).toBeGreaterThan(minimumWidth)

    const sourceAction = (question: string) =>
      askRow(page, question).getByRole('button', { name: 'Go to source', exact: true })

    const captureOrigin = async (question: string, width: number, name: string) => {
      const row = askRow(page, question)
      const origin = row.locator('[data-needs-you-origin]')
      const source = sourceAction(question)
      const menu = row.getByRole('button', { name: 'More actions', exact: true })
      await expect(resize).toHaveAttribute('aria-valuenow', String(width))
      await expect(origin).toBeInViewport({ ratio: 1 })
      await expect(source).toBeInViewport({ ratio: 1 })
      await expect(menu).toBeInViewport({ ratio: 1 })
      const [pathBox, actionBox, menuBox, rowBox] = await Promise.all([
        origin.boundingBox(),
        source.boundingBox(),
        menu.boundingBox(),
        row.boundingBox()
      ])
      if (!pathBox || !actionBox || !menuBox || !rowBox) {
        throw new Error('Expected the expanded origin and actions to render together')
      }
      expect(pathBox.x + pathBox.width).toBeLessThan(menuBox.x)
      expect(pathBox.y + pathBox.height).toBeLessThan(actionBox.y)
      expect(actionBox.x + actionBox.width).toBeLessThan(rowBox.x + rowBox.width)
      expect(await origin.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
      console.info(
        '[ask-origin-layout]',
        JSON.stringify({ name, width, pathBox, actionBox, menuBox })
      )
      await captureAskEvidence(electronApp, page, testInfo, name)
    }

    await captureOrigin(leftQuestion, defaultWidth, 'needs-you-origin-default')
    const expectSourcePane = async (leafId: string) => {
      await expect(tab(tabId)).toHaveAttribute('data-active', 'true')
      await expect
        .poll(() => waitForActivePaneHookDescriptor(page))
        .toEqual({
          worktreeId,
          paneKey: makePaneKey(tabId, leafId)
        })
      await expect(page.locator(`.pane[data-leaf-id="${leafId}"]`)).toBeVisible()
    }
    await sourceAction(leftQuestion).click()
    await expectSourcePane(left.leafId)
    await askRow(page, leftQuestion)
      .getByRole('button', { name: leftQuestion, exact: true })
      .click()

    await resize.press('Home')
    await expandAsk(page, rightQuestion)
    const row = askRow(page, rightQuestion)
    await expect(row.locator('[data-needs-you-origin]')).toHaveAttribute(
      'title',
      new RegExp(longProject)
    )
    await captureOrigin(rightQuestion, minimumWidth, 'needs-you-origin-narrow-long')
    for (let step = 0; step < 15; step++) {
      await resize.press('ArrowRight')
    }
    await captureOrigin(rightQuestion, minimumWidth + 180, 'needs-you-origin-wide-long')
    await row.getByRole('button', { name: rightQuestion, exact: true }).press('Tab')
    await expect(sourceAction(rightQuestion)).toBeFocused()
    await page.keyboard.press('Enter')
    await expectSourcePane(right.leafId)
    await row.getByRole('textbox', { name: rightQuestion }).fill('right only')
    await row.getByRole('button', { name: 'Submit', exact: true }).click()
    expect(await waitForAsk(owner, rightId, 5000)).toMatchObject({
      askId: rightId,
      status: 'answered',
      answers: { choice: { value: 'right only', source: 'input' } }
    })
    expect(await waitForAsk(owner, leftId, 1)).toMatchObject({ askId: leftId, status: 'pending' })
    await expect(askRow(page, leftQuestion)).toBeVisible()
    await owner.call('ask.cancel', { askId: leftId })
  })
})

async function captureAskEvidence(
  app: ElectronApplication,
  page: Page,
  testInfo: TestInfo,
  name: string
): Promise<void> {
  const window = await app.browserWindow(page)
  expect(await window.evaluate((win) => [win.isVisible(), win.isFocused()])).toEqual([false, false])
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const path = testInfo.outputPath('appearance-screenshots', `${name}.png`)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

const NOTES = 'What should the synthetic release notes say?'
const COUNT = 'How many jobs should the fixture run?'
const PREVIEW = 'Include a preview?'
const CHANNEL = 'Which synthetic channel?'
const MULTIPLE_QUESTIONS: AskQuestion[] = [
  { id: 'notes', type: 'text', question: NOTES },
  { id: 'jobs', type: 'number', question: COUNT, integer: true, min: 1, max: 9 },
  { id: 'preview', type: 'confirm', question: PREVIEW },
  { id: 'channel', type: 'select', question: CHANNEL, options: [{ value: 'team', label: 'Team' }] }
]

for (const deliberateSkip of [false, true]) {
  test(
    deliberateSkip
      ? 'Needs You sends only the explicitly confirmed skip to the owner CLI'
      : 'Needs You keeps a four-question ask open until all four answers are entered',
    async ({ electronApp, quirkyPage: page, owner }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 1200 })
      const origin = await setupAskPane(page)
      const askId = await registerAsk(owner, origin, MULTIPLE_QUESTIONS)
      const { home, profile } = await electronApp.evaluate(({ app }) => ({
        home: app.getPath('home'),
        profile: app.getPath('userData')
      }))

      await openNeedsYou(page)
      // Give the standalone panel the full column before proving all four fields are visible.
      const worktrees = page.getByRole('region', { name: 'Worktrees', exact: true })
      await worktrees.getByRole('button', { name: 'Close slot', exact: true }).click()
      await expect(worktrees).toBeHidden()
      const title = `${NOTES} (+3 more)`
      const row = askRow(page, title)
      const expand = row.getByRole('button', { name: title, exact: true })
      const notes = row.getByRole('textbox', { name: NOTES, exact: true })
      const count = row.getByRole('spinbutton', { name: COUNT, exact: true })
      const submit = row.getByRole('button', { name: 'Submit', exact: true })
      const review = page.getByRole('dialog', { name: 'Submit with unanswered questions?' })
      const value = 'Keep the synthetic release small.'

      await expand.click()
      await notes.fill(value)
      if (!deliberateSkip) {
        await submit.press('Enter')
        await expect(review.getByRole('listitem')).toHaveText([COUNT, PREVIEW, CHANNEL])
        await expect(review.getByRole('button', { name: 'Keep editing' })).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(review).toHaveCount(0)
        await expect(submit).toBeFocused()
        await count.fill('10')
        await submit.click()
        await expect(row.getByRole('alert')).toHaveText('Enter a number of at most 9.')
        await expect(review).toHaveCount(0)
        await count.fill('3')
      }

      await expect.poll(() => readPersistedDraft(owner, askId, 'notes')).toBe(value)
      if (!deliberateSkip) {
        await expect.poll(() => readPersistedDraft(owner, askId, 'jobs')).toBe('3')
      }
      await row.getByRole('button', { name: 'Collapse', exact: true }).click()
      await expand.click()
      await expect(notes).toHaveValue(value)
      await expect(count).toHaveValue(deliberateSkip ? '' : '3')
      const no = row.getByRole('group', { name: PREVIEW }).getByRole('button', { name: 'No' })
      const team = row.getByRole('button', { name: 'Team', exact: true })
      await no.click()
      await team.press('Space')
      await expect(no).toHaveAttribute('aria-pressed', 'true')
      await expect(team).toHaveAttribute('aria-pressed', 'true')

      if (deliberateSkip) {
        await submit.click()
        await expect(review.getByRole('listitem')).toHaveText([COUNT])
        await expect(review).toHaveCSS('opacity', '1')
        await captureAskEvidence(electronApp, page, testInfo, 'ask-four-questions-skip-review')
        await review.getByRole('button', { name: 'Submit and skip' }).click()
      } else {
        await expect(notes).toBeInViewport()
        await expect(submit).toBeInViewport()
        await expect
          .poll(() =>
            no.evaluate((element) =>
              element.getAnimations().some((a) => a.pending || a.playState === 'running')
            )
          )
          .toBe(false)
        await captureAskEvidence(electronApp, page, testInfo, 'ask-four-questions-filled')
        await submit.click()
      }
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          join(process.cwd(), 'out', 'cli', 'index.js'),
          'ask',
          'wait',
          '--id',
          askId,
          '--chunk-ms',
          '5000'
        ],
        { env: { HOME: home, QUIRKY_USER_DATA_PATH: profile }, timeout: 15_000 }
      )
      const receipt: unknown = JSON.parse(stdout)
      expect(receipt).toEqual(
        expect.objectContaining({
          askId,
          status: deliberateSkip ? 'partial' : 'answered',
          answers: {
            notes: { value, source: 'input' },
            ...(deliberateSkip ? {} : { jobs: { value: 3, source: 'input' } }),
            preview: { value: false, source: 'input' },
            channel: { value: 'team', label: 'Team', source: 'option' }
          },
          skipped: deliberateSkip ? ['jobs'] : []
        })
      )
      console.log(`Owner CLI: ${JSON.stringify(receipt)}`)
      await expect(row).toHaveCount(0)
    }
  )
}
