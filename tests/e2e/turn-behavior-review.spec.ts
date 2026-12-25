/**
 * How a turn's changes behave, end to end: Code Intelligence compares the turn's two snapshots, and
 * a reviewer goes from the Changes card to the hunk, writes a comment, leaves and comes back. The
 * agent is a stand-in that edits real files.
 */

import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Locator, Page } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import { getActiveWorktreeContext } from './helpers/markdown-editor-fixture'
import { chatComposer } from './helpers/native-chat-view'
import {
  allowAgent,
  capture,
  closeSettings,
  expectIdle,
  expectReply,
  linkPlugin,
  openNewChat,
  readChatTab,
  send,
  startQuirky,
  visibleChat,
  type Quirky
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect, test } from './helpers/quirky-app'
import { createTurnChangesRepo } from './helpers/turn-changes-repo'

const ANALYZER = 'quirky.code-intelligence'
const RETRY_FILE = 'src/reconnect.ts'
const OTHER_FILE = 'src/queue.ts'
const LIMIT_LINE = 'if (attempts >= MAX_ATTEMPTS) return'
const SHOW_RETRY = `Show change: Retry limit changed, reconnect in ${RETRY_FILE}`
const DRAFT = 'Why may this go on forever?'
const COMPARED = { timeout: 180_000 }

/** Turns the analyzer on for every project here. Its release is installed after the start. */
async function turnOnAnalyzer(page: Page): Promise<void> {
  await expect(async () => {
    const ready = await page.evaluate(async (pluginKey) => {
      const projects = (await window.api.plugins.listProjectChoices?.()) ?? []
      const installed = (await window.api.plugins.list()).some((one) => one.pluginKey === pluginKey)
      if (!installed || projects.length === 0) {
        return false
      }
      await window.api.plugins.grantProjects?.({
        pluginKey,
        projectKeys: projects.map(({ key }) => key)
      })
      const plugin = (await window.api.plugins.list()).find((one) => one.pluginKey === pluginKey)
      if (!plugin?.consentFingerprint) {
        return false
      }
      await window.api.plugins.consent({
        pluginKey,
        reviewedFingerprint: plugin.consentFingerprint,
        decision: 'approve'
      })
      return true
    }, ANALYZER)
    expect(ready).toBe(true)
  }).toPass({ timeout: 60_000 })
}

const cardOf = (page: Page, words: string): Locator =>
  visibleChat(page)
    .locator('section[data-turn-key]')
    .filter({ hasText: words })
    .getByRole('article', { name: /^Changes/ })

const behavior = (scope: Page | Locator): Locator =>
  scope.getByRole('region', { name: 'Behavioral changes', exact: true })

const fileToggle = (card: Locator, file: string): Locator =>
  card.getByRole('button', { name: new RegExp(`^Modified\\s*${file}`) })

const patchOf = (card: Locator, file: string): Locator =>
  card.getByRole('table', { name: `Changes to ${file}`, exact: true })

const turnTab = (page: Page): Locator =>
  page
    .locator('div.max-w-4xl:visible')
    .filter({ has: page.getByRole('heading', { level: 1, name: 'Changed during this turn' }) })

const markedLine = (scope: Locator): Locator => scope.locator('[aria-current="true"]')

const commentField = (card: Locator): Locator =>
  card.getByRole('textbox', { name: 'Comment on this line', exact: true })

/** A hidden window has no focus of its own, so this asks which element would get the keys. */
const expectKeyboardIn = (target: Locator): Promise<void> =>
  expect.poll(() => target.evaluate((node) => node.contains(document.activeElement))).toBe(true)

const expectKeyboardNotIn = (target: Locator): Promise<void> =>
  expect.poll(() => target.evaluate((node) => node.contains(document.activeElement))).toBe(false)

async function showChat(page: Page, worktreeId: string): Promise<void> {
  const tab = await readChatTab(page, worktreeId)
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${tab?.id}"]`).click()
  await expect(visibleChat(page)).toBeVisible()
}

test.describe('behavior of a turn', () => {
  // oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
  test('a changed retry leads to its hunk, and a comment survives leaving it', async ({}, testInfo) => {
    test.setTimeout(600_000)
    const standIn = createPiBoltStandIn()
    const repo = createTurnChangesRepo()
    let quirky: Quirky | undefined
    try {
      const launched = await startQuirky(testInfo, standIn, undefined, repo.path)
      quirky = launched
      let { page } = launched
      const { worktreeId } = launched
      await turnOnAnalyzer(page)
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      await closeSettings(page)
      const chat = await openNewChat(page)
      const prompt = 'remove the retry limit'

      await test.step('the comparison arrives without taking the keyboard', async () => {
        await send(page, chat, prompt)
        await expectReply(chat, 'Removed the retry limit.')
        const composer = chatComposer(chat)
        await composer.click()
        await expect(
          behavior(cardOf(page, prompt)).getByRole('button', { name: SHOW_RETRY })
        ).toBeVisible(COMPARED)
        await expectKeyboardIn(composer)
        await expect(cardOf(page, prompt)).toHaveCount(1)
        await capture(page, testInfo, 'turn-behavior-collapsed')
      })

      const card = cardOf(page, prompt)
      const showRetry = behavior(card).getByRole('button', { name: SHOW_RETRY })

      await test.step('one press shows the line that held the limit', async () => {
        await showRetry.click()
        const patch = patchOf(card, RETRY_FILE)
        await expect(markedLine(patch)).toContainText(LIMIT_LINE)
        await expect(markedLine(patch)).toBeInViewport()
        await expectKeyboardIn(showRetry)
        await expect(cardOf(page, prompt)).toHaveCount(1)
        await capture(page, testInfo, 'turn-behavior-hunk')
      })

      await test.step('a comment being written survives other files and tabs', async () => {
        await markedLine(patchOf(card, RETRY_FILE))
          .getByRole('button', { name: /^Comment on line/ })
          .click()
        await commentField(card).fill(DRAFT)
        await fileToggle(card, OTHER_FILE).click()
        await expect(patchOf(card, OTHER_FILE)).toBeVisible()
        await fileToggle(card, RETRY_FILE).click()
        await expect(commentField(card)).toHaveCount(0)
        await fileToggle(card, RETRY_FILE).click()
        await expect(commentField(card)).toHaveValue(DRAFT)

        await card.getByRole('button', { name: 'Review', exact: true }).click()
        const tab = turnTab(page)
        await behavior(tab).getByRole('button', { name: SHOW_RETRY }).click(COMPARED)
        await expect(markedLine(tab)).toContainText(LIMIT_LINE)
        await expect(tab.getByRole('checkbox', { checked: true })).toHaveCount(0)
        await capture(page, testInfo, 'turn-behavior-tab')

        await showChat(page, worktreeId)
        await expect(commentField(card)).toHaveValue(DRAFT)
        await expectKeyboardNotIn(commentField(card))
        await expect(cardOf(page, prompt)).toHaveCount(1)
      })

      await test.step('the list says what changed and what stays unclear', async () => {
        await behavior(card)
          .getByRole('button', { name: /behavioral changes?$/ })
          .click()
        const change = behavior(card).getByRole('listitem', { name: 'Retry limit changed' })
        await expect(change).toContainText('Limit 3')
        await expect(change).toContainText('No limit found')
        await expect(change).toContainText('It could keep repeating')
        await expect(behavior(card)).toContainText('It doesn’t show who made each change.')
        await change.scrollIntoViewIfNeeded()
        await capture(page, testInfo, 'turn-behavior-list')
      })

      await test.step('the comment goes to the agent like any other', async () => {
        await card.getByRole('button', { name: 'Add comment', exact: true }).click()
        await card.getByRole('button', { name: 'Send 1 comment to agent', exact: true }).click()
        await expect.poll(() => standIn.prompts().at(-1)).toContain(DRAFT)
        await expectIdle(chat)
      })

      await test.step('with the analyzer off, the files are still there to review', async () => {
        await page.evaluate(async (pluginKey) => {
          await window.api.plugins.setEnabled({ pluginKey, enabled: false })
        }, ANALYZER)
        page = await launched.restart()
        await expect
          .poll(async () => (await readChatTab(page, worktreeId))?.id, { timeout: 30_000 })
          .toBeTruthy()
        await showChat(page, worktreeId)
        const kept = cardOf(page, prompt)
        await kept.getByRole('button', { name: /files changed/ }).click({ timeout: 30_000 })
        await fileToggle(kept, RETRY_FILE).click()
        await expect(patchOf(kept, RETRY_FILE)).toContainText(LIMIT_LINE)
        await expect(kept.getByRole('button', { name: 'Review', exact: true })).toBeVisible()
        await expect(behavior(page)).toHaveCount(0)
        await capture(page, testInfo, 'turn-behavior-analyzer-off')
      })
    } finally {
      await quirky?.dispose()
      standIn.dispose()
      repo.dispose()
    }
  })

  // oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
  test('a folder without Git says that it has nothing to compare', async ({}, testInfo) => {
    test.setTimeout(300_000)
    const standIn = createPiBoltStandIn()
    const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-e2e-plain-folder-')))
    let quirky: Quirky | undefined
    try {
      quirky = await startQuirky(testInfo, standIn)
      const { page } = quirky
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      await closeSettings(page)
      await page.evaluate(async (folderPath) => {
        if (!(await window.__store?.getState().addNonGitFolder(folderPath))) {
          throw new Error('Could not add the folder workspace')
        }
      }, folder)
      await expect.poll(async () => (await getActiveWorktreeContext(page)).rootPath).toBe(folder)
      await turnOnAnalyzer(page)

      const chat = await openNewChat(page)
      await send(page, chat, 'run a command here')
      await expectReply(chat, 'Ran a command here.')
      const card = cardOf(page, 'run a command here')
      await expect(behavior(card)).toContainText('wasn’t captured both before and after', COMPARED)
      await expect(behavior(card).getByRole('button')).toHaveCount(0)
      await card.getByRole('button', { name: /^1 file changed/ }).click()
      await expect(card.getByText('notes.md')).toBeVisible()
      await capture(page, testInfo, 'turn-behavior-folder')
    } finally {
      await quirky?.dispose()
      standIn.dispose()
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
