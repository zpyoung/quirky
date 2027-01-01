/**
 * What a `pi-bolt` turn changed, end to end: its Changes card, the "Turn changes" tab, reverting
 * from it, and undoing only Pi's own edits. The program is a stand-in that edits real files.
 */

import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import { installGitStatusReader } from './helpers/desktop-git-status'
import { getActiveWorktreeContext } from './helpers/markdown-editor-fixture'
import {
  allowAgent,
  capture,
  captureThemes,
  closeSettings,
  composerStop,
  expectIdle,
  expectReply,
  linkPlugin,
  openNewChat,
  packPlugin,
  readChatTab,
  send,
  setTheme,
  startQuirky,
  turnModuleOn,
  visibleChat,
  type Quirky
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect, test } from './helpers/quirky-app'
import { createTurnChangesRepo, numberedLines, SEEDED_LOCKFILE } from './helpers/turn-changes-repo'

const TITLE = 'Changed during this turn'
const COMMAND_RAN_ON_CARD = "A command ran in this turn. Quirky can't tell who made these changes."
const NOTHING_SELECTED = 'Nothing is selected.'
const COMMAND_RAN_IN_TAB = "A command ran, so Quirky can't tell who made these changes."
const BUSY = 'Nothing was reverted. Pi is still working. Try again when it finishes.'
const OVERLAP =
  'not reverted. The lines changed again since this turn. The file still has the newer version.'
const COMBINED_DIFF_UNSAVED =
  'not reverted. You have unsaved edits in View all changes, here or in a workspace that shares this folder. Open it to save or discard them, then try again.'
const NOT_GIT_COMMAND =
  "View only. This folder isn't a Git repository. A command ran, and Quirky can't list what it changed."
const AGENT_STARTED =
  'View only. Pi started this turn by itself, so Quirky has no snapshot from before it.'

const UNDO_NOTE = 'Pi will be told with your next message.'
const CHANGED_SINCE_SHOWN =
  'Something changed since Quirky showed you this, so it left every file alone. Check again to see what Undo would do now.'
const UNDO_BUSY = 'Pi is still working. Undo is available when it finishes.'
const UNDO_NOT_AVAILABLE =
  "Undo isn't available for this turn. Quirky didn't save the earlier versions."
const CHANGED_AGAIN = 'The same or neighboring lines changed again after Pi edited them.'

const turnOf = (page: Page, words: string): Locator =>
  visibleChat(page).locator('section[data-turn-key]').filter({ hasText: words })

const cardOf = (page: Page, words: string): Locator =>
  turnOf(page, words).getByRole('article', { name: /^Changes/ })

const fileRow = (card: Locator, file: string): Locator =>
  card.getByRole('listitem').filter({ has: card.page().getByTitle(file, { exact: true }) })

const revertedMark = (card: Locator, file: string): Locator =>
  fileRow(card, file).getByText('reverted', { exact: true })

const undoneMark = (card: Locator, file: string): Locator =>
  fileRow(card, file).getByText('undone', { exact: true })

const undoDialog = (page: Page, title: string): Locator =>
  page.getByRole('dialog', { name: title, exact: true })

const changesTab = (page: Page): Locator =>
  page
    .locator('div.max-w-4xl:visible')
    .filter({ has: page.getByRole('heading', { level: 1, name: TITLE, exact: true }) })

const section = (tab: Locator, file: string): Locator =>
  tab.locator(`section[aria-label="${file}"]`)

const hunkBox = (tab: Locator, line: number, file: string): Locator =>
  tab.getByRole('checkbox', { name: `Revert line ${line} in ${file}`, exact: true })

const checkedBoxes = (tab: Locator): Locator => tab.getByRole('checkbox', { checked: true })

const button = (scope: Locator, name: string): Locator =>
  scope.getByRole('button', { name, exact: true })

const text = (scope: Locator, words: string): Locator => scope.getByText(words, { exact: true })

/** A file's changes are read as its section nears the screen. */
async function showSections(tab: Locator, ...files: string[]): Promise<void> {
  for (const file of files) {
    await section(tab, file).scrollIntoViewIfNeeded()
    await expect(section(tab, file).getByText('Loading diff')).toHaveCount(0, { timeout: 30_000 })
  }
}

async function showChat(page: Page, worktreeId: string): Promise<void> {
  const tab = await readChatTab(page, worktreeId)
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${tab?.id}"]`).click()
  await expect(visibleChat(page)).toBeVisible()
}

async function openTurnTab(
  page: Page,
  worktreeId: string,
  words: string,
  action = 'Review'
): Promise<Locator> {
  await showChat(page, worktreeId)
  await button(cardOf(page, words), action).click({ timeout: 30_000 })
  const tab = changesTab(page)
  await expect(tab).toBeVisible()
  return tab
}

/** A one or two file card is a single line until it is opened. */
async function expandSmallCard(card: Locator): Promise<void> {
  const toggle = card.getByRole('button', { name: /files? changed/ })
  if ((await toggle.getAttribute('aria-expanded')) === 'false') {
    await toggle.click()
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
}

async function readActiveEditorTabId(page: Page, worktreeId: string): Promise<string> {
  const read = (): Promise<string | null> =>
    page.evaluate((id) => {
      const state = window.__store?.getState()
      const tab = state?.unifiedTabsByWorktree[id]?.find(
        (entry) =>
          entry.entityId === state.activeFileId &&
          entry.groupId === state.activeGroupIdByWorktree[id]
      )
      return tab?.id ?? null
    }, worktreeId)
  await expect.poll(read).not.toBeNull()
  return (await read()) ?? ''
}

const tabStripEntry = (page: Page, tabId: string): Locator =>
  page.locator(`[data-tab-id="${tabId}"]`).first()

async function closeTab(page: Page, tabId: string): Promise<void> {
  const tab = tabStripEntry(page, tabId)
  // a tab that isn't active shows its close button only under the pointer.
  await tab.hover()
  await tab.getByRole('button', { name: 'Close tab' }).click()
  await expect(page.locator(`[data-tab-id="${tabId}"]`)).toHaveCount(0)
}

async function captureShowing(
  page: Page,
  testInfo: TestInfo,
  name: string,
  shown: Locator
): Promise<void> {
  await shown.scrollIntoViewIfNeeded()
  await capture(page, testInfo, name)
}

test.describe('plugin agent turn changes', () => {
  // oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
  test('review and revert what pi-bolt turns changed', async ({}, testInfo) => {
    test.setTimeout(600_000)
    const standIn = createPiBoltStandIn()
    const repo = createTurnChangesRepo()
    let quirky: Quirky | undefined
    try {
      const launched = await startQuirky(testInfo, standIn, undefined, repo.path)
      quirky = launched
      let { page } = launched
      const { worktreeId } = launched
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      await closeSettings(page)
      await setTheme(page, 'light')
      const chat = await openNewChat(page)

      await test.step('a small turn is one line that opens', async () => {
        await send(page, chat, 'make a small change')
        await expectReply(chat, 'Made a small change.')
        const card = cardOf(page, 'make a small change')
        const toggle = card.getByRole('button', { name: /^2 files changed/ })
        await expect(toggle).toHaveAttribute('aria-expanded', 'false', { timeout: 30_000 })
        await expect(card.getByRole('listitem')).toHaveCount(0)
        await expect(button(card, 'Review')).toBeVisible({ timeout: 30_000 })
        // The module that saves versions is off here.
        await expect(text(card, UNDO_NOT_AVAILABLE)).toBeVisible()
        await expect(button(card, 'Undo')).toHaveCount(0)
        await captureThemes(page, testInfo, 'turn-card-small', card)
        await toggle.click()
        await expect(card.getByRole('listitem')).toHaveCount(2)
        await expect(fileRow(card, 'src/retry.ts')).toBeVisible()
        await expect(fileRow(card, 'src/retry.test.ts')).toBeVisible()
        await captureThemes(page, testInfo, 'turn-card-small-open', card)
      })

      await test.step('a turn with a new file and a command says what it knows', async () => {
        await send(page, chat, 'make mixed changes')
        await expectReply(chat, 'Made mixed changes.')
        const card = cardOf(page, 'make mixed changes')
        await expect(card.getByRole('heading', { name: TITLE })).toBeVisible({ timeout: 30_000 })
        await expect(card.getByRole('listitem')).toHaveCount(3)
        await expect(fileRow(card, 'pnpm-lock.yaml')).toBeVisible()
        await expect(fileRow(card, 'scripts/tmp-check.mjs')).toBeVisible()
        await expect(fileRow(card, 'src/queue.ts')).toBeVisible()
        await expect(text(card, COMMAND_RAN_ON_CARD)).toBeVisible()
        await expect(button(card, 'Review')).toBeVisible({ timeout: 30_000 })
        await captureThemes(page, testInfo, 'turn-card-mixed', card)
      })

      await test.step('a large turn lists four files, then all of them', async () => {
        await send(page, chat, 'change many files')
        await expectReply(chat, 'Changed many files.')
        const card = cardOf(page, 'change many files')
        await expect(card.getByRole('listitem')).toHaveCount(4, { timeout: 30_000 })
        for (const name of ['api', 'errors', 'index', 'pages']) {
          await expect(fileRow(card, `src/client/${name}.ts`)).toBeVisible()
        }
        const showAll = button(card, 'Show all 6')
        await expect(showAll).toBeVisible()
        await captureShowing(page, testInfo, 'turn-card-large', card)
        await showAll.click()
        await expect(card.getByRole('listitem')).toHaveCount(6)
        await expect(fileRow(card, 'src/legacy.ts')).toBeVisible()
        await expect(fileRow(card, 'src/new-name.ts')).toBeVisible()
        await expect(showAll).toHaveCount(0)
      })

      await test.step('Review opens with nothing selected', async () => {
        const tab = await openTurnTab(page, worktreeId, 'make mixed changes')
        await showSections(tab, 'pnpm-lock.yaml', 'src/queue.ts', 'scripts/tmp-check.mjs')
        await expect(text(tab, `${NOTHING_SELECTED} ${COMMAND_RAN_IN_TAB}`)).toBeVisible()
        await expect(button(tab, 'Revert selected')).toBeDisabled()
        await expect(tab.getByRole('checkbox')).toHaveCount(3)
        await expect(checkedBoxes(tab)).toHaveCount(0)
        const created = section(tab, 'scripts/tmp-check.mjs')
        await expect(button(created, 'Delete this file: scripts/tmp-check.mjs')).toBeVisible()
        await expect(created.getByRole('checkbox')).toHaveCount(0)
        await captureThemes(
          page,
          testInfo,
          'turn-changes-default',
          tab.getByRole('heading', { level: 1 })
        )

        await button(tab, 'Select all 3 changes').click()
        await expect(checkedBoxes(tab)).toHaveCount(3)
        await expect(button(tab, 'Revert selected (3)')).toBeEnabled()
        await expect(created.getByRole('checkbox')).toHaveCount(0)
        await button(tab, 'Clear selection').click()
        await expect(checkedBoxes(tab)).toHaveCount(0)
      })

      await test.step('one of two changes in a file is reverted', async () => {
        const tab = changesTab(page)
        await hunkBox(tab, 4, 'src/queue.ts').click()
        await expect(text(tab, `1 change selected. ${COMMAND_RAN_IN_TAB}`)).toBeVisible()
        await captureShowing(
          page,
          testInfo,
          'turn-changes-selected',
          hunkBox(tab, 4, 'src/queue.ts')
        )
        await button(tab, 'Revert selected (1)').click()
        await expect.poll(() => repo.read('src/queue.ts')).toBe(numberedLines('queue', 20))
        await expect(text(tab, 'src/queue.ts: reverted.')).toBeVisible()
        await expect(text(tab, 'Line 4, reverted')).toBeVisible()
        await expect(text(tab, '1 of 4 changes reverted')).toBeVisible()
        await expect(hunkBox(tab, 4, 'src/queue.ts')).toHaveCount(0)
        await expect(hunkBox(tab, 20, 'src/queue.ts')).toBeVisible()
        expect(repo.read('pnpm-lock.yaml')).toBe(`${SEEDED_LOCKFILE}retry@4.1.1\n`)

        await showChat(page, worktreeId)
        const row = text(
          chat,
          'Reverted changes in src/queue.ts. Pi will be told with your next message.'
        )
        await expect(row).toBeVisible()
        await captureShowing(page, testInfo, 'turn-note-row', row)
      })

      await test.step('only the next message carries the note to Pi', async () => {
        await send(page, chat, 'check in one')
        await expectReply(chat, 'Checked in: one')
        const noted = standIn.prompts().at(-1)
        expect(noted).toContain('Note from Quirky')
        expect(noted).toContain('- "src/queue.ts"')
        expect(noted).toContain('check in one')
        await send(page, chat, 'check in two')
        await expectReply(chat, 'Checked in: two')
        const plain = standIn.prompts().at(-1)
        expect(plain).toContain('check in two')
        expect(plain).not.toContain('Note from Quirky')
        await expect(chat.getByText('Note from Quirky')).toHaveCount(0)
      })

      await test.step('a later edit on the same lines leaves that file alone', async () => {
        const later = numberedLines('retry').replace('retry03 = 3\n', 'retry03 = 999\n')
        repo.write('src/retry.ts', later)
        const tab = await openTurnTab(page, worktreeId, 'make a small change')
        await showSections(tab, 'src/retry.ts', 'src/retry.test.ts')
        await button(tab, 'Select all 2 changes').click()
        await button(tab, 'Revert selected (2)').click()
        await expect.poll(() => repo.read('src/retry.test.ts')).toBe(numberedLines('expected'))
        expect(repo.read('src/retry.ts')).toBe(later)
        await expect(text(tab, '1 of 2 changes reverted.')).toBeVisible()
        await expect(text(tab, `src/retry.ts: ${OVERLAP}`)).toBeVisible()
        await expect(text(tab, 'src/retry.test.ts: reverted.')).toBeVisible()
        const versions = tab.getByRole('group', { name: 'Versions of src/retry.ts' })
        await expect(text(versions, 'In the file now')).toBeVisible()
        await expect(versions).toContainText('export const retry03 = 999')
        await captureShowing(page, testInfo, 'turn-changes-overlap', versions)

        await showChat(page, worktreeId)
        const card = cardOf(page, 'make a small change')
        await expandSmallCard(card)
        await expect(revertedMark(card, 'src/retry.test.ts')).toBeVisible()
        await expect(revertedMark(card, 'src/retry.ts')).toHaveCount(0)
      })

      await test.step('unsaved text elsewhere in an open file loses the change too', async () => {
        const file = 'src/client/api.ts'
        await page.evaluate(
          ({ filePath, relativePath, worktreeId }) => {
            window.__store
              ?.getState()
              .openFile(
                { filePath, relativePath, worktreeId, language: 'typescript', mode: 'edit' },
                { preview: false }
              )
          },
          { filePath: path.join(repo.path, file), relativePath: file, worktreeId }
        )
        const editorTabId = await readActiveEditorTabId(page, worktreeId)
        const draft = (): Promise<string | null> =>
          page.evaluate(
            (id) => window.__store?.getState().editorDrafts[id] ?? null,
            path.join(repo.path, file)
          )
        const editor = page.locator('.monaco-editor:visible').first()
        await editor.locator('.view-line').filter({ hasText: 'api24 = 24' }).click()
        await page.keyboard.press('End')
        await page.keyboard.press('Enter')
        await page.keyboard.type('// unsaved note')
        await expect.poll(draft).toBe(`${numberedLines('api', 3)}// unsaved note\n`)

        const tab = await openTurnTab(page, worktreeId, 'change many files')
        await showSections(tab, file)
        await hunkBox(tab, 3, file).click()
        await button(tab, 'Revert selected (1)').click()
        await expect.poll(() => repo.read(file)).toBe(numberedLines('api'))
        await expect(text(tab, `${file}: reverted.`)).toBeVisible()
        await expect.poll(draft).toBe(`${numberedLines('api')}// unsaved note\n`)

        await tabStripEntry(page, editorTabId).click()
        const dirty = tabStripEntry(page, editorTabId).locator('[data-tab-dirty]')
        await expect(dirty).toHaveCount(1)
        await expect(editor).toContainText('// unsaved note')
        await expect(editor).not.toContainText('api03 = 300')
        await editor.locator('.view-line').filter({ hasText: '// unsaved note' }).click()
        await page.keyboard.press('ControlOrMeta+S')
        await expect.poll(() => repo.read(file)).toBe(`${numberedLines('api')}// unsaved note\n`)
        await expect(dirty).toHaveCount(0)
      })

      await test.step('the created file is deleted and the deleted one restored', async () => {
        const mixed = await openTurnTab(page, worktreeId, 'make mixed changes')
        const created = section(mixed, 'scripts/tmp-check.mjs')
        await button(created, 'Delete this file: scripts/tmp-check.mjs').click()
        await expect.poll(() => repo.exists('scripts/tmp-check.mjs')).toBe(false)
        await expect(text(created, 'Deleted')).toBeVisible()

        const large = await openTurnTab(page, worktreeId, 'change many files')
        await showSections(large, 'src/legacy.ts')
        const legacy = section(large, 'src/legacy.ts')
        await button(legacy, 'Restore this file: src/legacy.ts').click()
        await expect.poll(() => repo.exists('src/legacy.ts')).toBe(true)
        expect(repo.read('src/legacy.ts')).toBe(numberedLines('legacy'))
        await expect(text(legacy, 'Restored')).toBeVisible()
      })

      await test.step('a turn with everything reverted says so', async () => {
        const tab = await openTurnTab(page, worktreeId, 'make mixed changes')
        await button(tab, 'Select all 2 changes').click()
        await button(tab, 'Revert selected (2)').click()
        await expect.poll(() => repo.read('src/queue.ts')).toBe(numberedLines('queue'))
        await expect.poll(() => repo.read('pnpm-lock.yaml')).toBe(SEEDED_LOCKFILE)
        const all = text(
          tab,
          'All 4 changes were reverted. Pi will be told with your next message.'
        )
        await expect(all).toBeVisible()
        await captureShowing(page, testInfo, 'turn-changes-reverted', all)

        await showChat(page, worktreeId)
        const card = cardOf(page, 'make mixed changes')
        await expect(text(card, 'All changes were reverted.')).toBeVisible()
        for (const file of ['pnpm-lock.yaml', 'scripts/tmp-check.mjs', 'src/queue.ts']) {
          await expect(revertedMark(card, file)).toBeVisible()
        }
        await captureShowing(page, testInfo, 'turn-card-reverted', card)
      })

      await test.step('a revert is refused while a turn runs', async () => {
        await showChat(page, worktreeId)
        await send(page, chat, 'take it slow')
        await expect(chat.getByText('Working on it.')).toBeVisible({ timeout: 30_000 })
        const file = 'src/client/errors.ts'
        const tab = await openTurnTab(page, worktreeId, 'change many files')
        await showSections(tab, file)
        await hunkBox(tab, 3, file).click()
        await button(tab, 'Revert selected (1)').click()
        await expect(text(tab, BUSY)).toBeVisible()
        expect(repo.read(file)).toBe(numberedLines('errors', 3))

        await showChat(page, worktreeId)
        await composerStop(chat).click()
        await expectIdle(chat)
      })

      await test.step('a turn Pi started by itself can only be viewed', async () => {
        await send(page, chat, 'edit on your own')
        await expectReply(chat, 'The background edit is done.')
        const turn = turnOf(page, 'The background edit is done.')
        await expect(turn.locator('[data-chat-row="agent-started"]')).toBeVisible()
        const tab = await openTurnTab(page, worktreeId, 'The background edit is done.', 'View diff')
        await expect(text(tab, AGENT_STARTED)).toBeVisible()
        await expect(section(tab, 'src/notes.ts')).toContainText('export const note03 = 300', {
          timeout: 30_000
        })
        await expect(tab.getByRole('checkbox')).toHaveCount(0)
        await expect(tab.getByRole('button', { name: /^Revert selected/ })).toHaveCount(0)
        await captureShowing(page, testInfo, 'turn-changes-view-only', text(tab, AGENT_STARTED))
      })

      await test.step('unsaved edits in View all changes block the revert', async () => {
        const dirtied = 'src/client/index.ts'
        const file = 'src/client/errors.ts'
        await showChat(page, worktreeId)
        await installGitStatusReader(page)
        await page.evaluate(
          async ({ worktreeId, repoPath, dirtied }) => {
            const status = await window.__readGitStatus(repoPath)
            const state = window.__store?.getState()
            state?.setGitStatus(worktreeId, status)
            state?.openAllDiffs(
              worktreeId,
              repoPath,
              undefined,
              'unstaged',
              status.entries.filter((entry) => entry.area === 'unstaged' && entry.path === dirtied)
            )
          },
          { worktreeId, repoPath: repo.path, dirtied }
        )
        const viewAllTabId = await readActiveEditorTabId(page, worktreeId)
        await page
          .locator('.modified-in-monaco-diff-editor:visible .view-line')
          .filter({ hasText: 'index03 = 300' })
          .click({ timeout: 30_000 })
        await page.keyboard.press('End')
        await page.keyboard.type(' // unsaved')
        const header = page
          .locator('span[title="Copy path"]')
          .filter({ hasText: 'index.ts' })
          .locator('xpath=..')
        await expect(text(header, 'M')).toBeVisible()

        const refuse = async (): Promise<Locator> => {
          const tab = await openTurnTab(page, worktreeId, 'change many files')
          await showSections(tab, file)
          await hunkBox(tab, 3, file).check()
          await button(tab, 'Revert selected (1)').click()
          await expect(text(tab, `${file}: ${COMBINED_DIFF_UNSAVED}`)).toBeVisible()
          await expect(text(tab, '0 of 1 change reverted.')).toBeVisible()
          expect(repo.read(file)).toBe(numberedLines('errors', 3))
          return tab
        }
        const blocked = await refuse()
        await captureShowing(
          page,
          testInfo,
          'turn-changes-unsaved-blocked',
          text(blocked, `${file}: ${COMBINED_DIFF_UNSAVED}`)
        )

        // Closing View all changes keeps its unsaved edits, so they still block. The turn's tab
        // is closed too, so the second answer can't be the first one still on screen.
        await closeTab(page, await readActiveEditorTabId(page, worktreeId))
        await closeTab(page, viewAllTabId)
        await refuse()
        expect(repo.read(dirtied)).toBe(numberedLines('index', 3))
      })

      await test.step('after a restart the cards still show what was reverted', async () => {
        const before = await readChatTab(page, worktreeId)
        page = await launched.restart()
        await expect
          .poll(async () => (await readChatTab(page, worktreeId))?.entityId, { timeout: 30_000 })
          .toBe(before?.entityId)
        await showChat(page, worktreeId)

        const mixed = cardOf(page, 'make mixed changes')
        await expect(text(mixed, 'All changes were reverted.')).toBeVisible({ timeout: 30_000 })
        for (const file of ['pnpm-lock.yaml', 'scripts/tmp-check.mjs', 'src/queue.ts']) {
          await expect(revertedMark(mixed, file)).toBeVisible()
        }
        const small = cardOf(page, 'make a small change')
        await expandSmallCard(small)
        await expect(revertedMark(small, 'src/retry.test.ts')).toBeVisible()
        await expect(revertedMark(small, 'src/retry.ts')).toHaveCount(0)
        const large = cardOf(page, 'change many files')
        await button(large, 'Show all 6').click()
        await expect(revertedMark(large, 'src/client/api.ts')).toBeVisible()
        await expect(revertedMark(large, 'src/legacy.ts')).toBeVisible()
        await expect(revertedMark(large, 'src/client/errors.ts')).toHaveCount(0)
        await expect(revertedMark(large, 'src/new-name.ts')).toHaveCount(0)
      })
    } finally {
      await quirky?.dispose()
      standIn.dispose()
      repo.dispose()
    }
  })

  // oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
  test('undo takes back only what Pi’s own edits did', async ({}, testInfo) => {
    test.setTimeout(300_000)
    // The module that saves versions runs on a build with a committed report: only Linux has one.
    const standIn = createPiBoltStandIn({ platform: 'linux-x64', chatView: true })
    const repo = createTurnChangesRepo()
    let quirky: Quirky | undefined
    try {
      await packPlugin(standIn)
      const launched = await startQuirky(testInfo, standIn, undefined, repo.path)
      quirky = launched
      let { page } = launched
      const { worktreeId } = launched
      await linkPlugin(page, standIn.pluginDir)
      await allowAgent(page, standIn)
      await turnModuleOn(page, /^Edit versions/)
      await closeSettings(page)
      await setTheme(page, 'light')
      const chat = await openNewChat(page)

      await test.step('later edits on other lines stay, and Pi hears of it once', async () => {
        await send(page, chat, 'make a small change')
        await expectReply(chat, 'Made a small change.')
        const card = cardOf(page, 'make a small change')
        await expect(button(card, 'Undo')).toBeVisible({ timeout: 30_000 })
        await captureThemes(page, testInfo, 'turn-undo-card-small', card)
        repo.write('src/retry.ts', numberedLines('retry', 3, 20))

        await button(card, 'Undo').click()
        const dialog = undoDialog(page, "Undo Pi's edits to 2 files?")
        await expect(text(dialog, 'Later changes to it will be kept.')).toHaveCount(1)
        await expect(dialog).toContainText('The chat stays as it is.')
        await captureThemes(page, testInfo, 'turn-undo-preview', dialog)
        expect(repo.read('src/retry.ts')).toBe(numberedLines('retry', 3, 20))

        await button(dialog, 'Undo').click()
        await expect(dialog).toBeHidden()
        expect(repo.read('src/retry.ts')).toBe(numberedLines('retry', 20))
        expect(repo.read('src/retry.test.ts')).toBe(numberedLines('expected'))
        await expect(text(card, "Pi's edits to 2 files are undone.")).toBeVisible()
        await expect(button(card, 'Undo')).toHaveCount(0)
        await expandSmallCard(card)
        await expect(undoneMark(card, 'src/retry.ts')).toBeVisible()
        await expect(undoneMark(card, 'src/retry.test.ts')).toBeVisible()
        const row = chat.getByText(/^Undid Pi's edits in /)
        await expect(row).toContainText(UNDO_NOTE)
        await captureThemes(page, testInfo, 'turn-undo-applied', card)
        await captureShowing(page, testInfo, 'turn-undo-note-row', row)

        expect(standIn.prompts()).toHaveLength(1)
        await send(page, chat, 'check in one')
        await expectReply(chat, 'Checked in: one')
        const noted = standIn.prompts().at(-1)
        expect(noted).toContain('Note from Quirky')
        expect(noted).toContain('- "src/retry.ts"')
        await send(page, chat, 'check in two')
        await expectReply(chat, 'Checked in: two')
        expect(standIn.prompts().at(-1)).not.toContain('Note from Quirky')
      })

      await test.step('a file changed on the same lines is left alone, and says why', async () => {
        await send(page, chat, 'make mixed changes')
        await expectReply(chat, 'Made mixed changes.')
        const card = cardOf(page, 'make mixed changes')
        const byPi = card.getByRole('region', { name: 'Edited by Pi' })
        const others = card.getByRole('region', { name: TITLE })
        await expect(byPi.getByRole('listitem')).toHaveCount(2, { timeout: 30_000 })
        await expect(others.getByRole('listitem')).toHaveCount(1)
        await expect(fileRow(others, 'pnpm-lock.yaml')).toBeVisible()
        await expect(text(card, COMMAND_RAN_ON_CARD)).toBeVisible()
        await captureThemes(page, testInfo, 'turn-undo-card-sections', card)
        const later = numberedLines('queue', 4, 20).replace('queue04 = 400', 'queue04 = 999')
        repo.write('src/queue.ts', later)

        await button(card, 'Undo all').click()
        const dialog = undoDialog(page, "Undo Pi's edits to 1 of 2 files?")
        await expect(text(dialog, `Will be left alone. ${CHANGED_AGAIN}`)).toBeVisible()
        await expect(text(dialog, 'Pi created this file. It will be removed.')).toBeVisible()
        await captureThemes(page, testInfo, 'turn-undo-preview-partly', dialog)
        await button(dialog, 'Undo').click()
        await expect(dialog).toBeHidden()
        expect(repo.exists('scripts/tmp-check.mjs')).toBe(false)
        expect(repo.read('src/queue.ts')).toBe(later)
        expect(repo.read('pnpm-lock.yaml')).toBe(`${SEEDED_LOCKFILE}retry@4.1.1\n`)
        await expect(text(card, "Pi's edits are undone in 1 of 2 files.")).toBeVisible()
        await expect(text(byPi, `Not undone. ${CHANGED_AGAIN}`)).toBeVisible()
        await expect(undoneMark(card, 'scripts/tmp-check.mjs')).toBeVisible()
        await expect(undoneMark(card, 'src/queue.ts')).toHaveCount(0)
        await captureThemes(page, testInfo, 'turn-undo-applied-partly', card)
      })

      await test.step('one file can be undone alone, and nothing while Pi works', async () => {
        await send(page, chat, 'change many files')
        await expectReply(chat, 'Changed many files.')
        const card = cardOf(page, 'change many files')
        const undoOne = button(card, 'Undo in src/client/errors.ts')
        await undoOne.click({ timeout: 30_000 })
        const dialog = undoDialog(page, "Undo Pi's edits to 1 file?")
        await expect(dialog).toContainText('src/client/errors.ts')
        await expect(dialog).not.toContainText('src/client/api.ts')
        await captureThemes(page, testInfo, 'turn-undo-preview-one-file', dialog)
        await button(dialog, 'Cancel').click()
        await expect(dialog).toBeHidden()
        await expect(undoOne).toBeFocused()
        expect(repo.read('src/client/errors.ts')).toBe(numberedLines('errors', 3))

        await send(page, chat, 'take it slow')
        await expect(chat.getByText('Working on it.')).toBeVisible({ timeout: 30_000 })
        await expect(text(card, UNDO_BUSY)).toBeVisible()
        await expect(button(card, 'Undo all')).toBeDisabled()
        await captureThemes(page, testInfo, 'turn-undo-while-working', card)
        await composerStop(chat).click()
        await expectIdle(chat)
        await expect(text(card, UNDO_BUSY)).toHaveCount(0)
      })

      await test.step('a save after the preview stops the undo before any file', async () => {
        const card = cardOf(page, 'change many files')
        await button(card, 'Undo all').click({ timeout: 30_000 })
        const dialog = undoDialog(page, "Undo Pi's edits to 4 files?")
        await expect(dialog).toBeVisible()
        const saved = numberedLines('pages', 3, 20)
        repo.write('src/client/pages.ts', saved)
        await button(dialog, 'Undo').click()

        const refused = undoDialog(page, 'Nothing was undone')
        await expect(text(refused, CHANGED_SINCE_SHOWN)).toBeVisible()
        for (const name of ['api', 'errors', 'index']) {
          expect(repo.read(`src/client/${name}.ts`)).toBe(numberedLines(name, 3))
        }
        expect(repo.read('src/client/pages.ts')).toBe(saved)
        await captureThemes(page, testInfo, 'turn-undo-refused', refused)

        await button(refused, 'Check again').click()
        await expect(text(dialog, 'Later changes to it will be kept.')).toBeVisible()
        await button(dialog, 'Undo').click()
        await expect(dialog).toBeHidden()
        for (const name of ['api', 'errors', 'index']) {
          expect(repo.read(`src/client/${name}.ts`)).toBe(numberedLines(name))
        }
        expect(repo.read('src/client/pages.ts')).toBe(numberedLines('pages', 20))
        await expect(text(card, "Pi's edits to 4 files are undone.")).toBeVisible()
      })

      await test.step('after a restart the cards still say what was undone', async () => {
        page = await launched.restart()
        await expect.poll(() => readChatTab(page, worktreeId), { timeout: 30_000 }).not.toBeNull()
        await showChat(page, worktreeId)
        const mixed = cardOf(page, 'make mixed changes')
        await expect(text(mixed, "Pi's edits are undone in 1 of 2 files.")).toBeVisible({
          timeout: 30_000
        })
        await expect(undoneMark(mixed, 'scripts/tmp-check.mjs')).toBeVisible()
        const large = cardOf(page, 'change many files')
        await expect(text(large, "Pi's edits to 4 files are undone.")).toBeVisible()
        await expect(button(large, 'Undo all')).toHaveCount(0)
      })
    } finally {
      await quirky?.dispose()
      standIn.dispose()
      repo.dispose()
    }
  })

  // oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
  test('a folder without Git where a command ran is view only', async ({}, testInfo) => {
    test.setTimeout(180_000)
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

      const chat = await openNewChat(page)
      await send(page, chat, 'run a command here')
      await expectReply(chat, 'Ran a command here.')
      const card = cardOf(page, 'run a command here')
      await expect(text(card, NOT_GIT_COMMAND)).toBeVisible({ timeout: 30_000 })
      await expect(card.getByRole('button', { name: /^1 file changed/ })).toBeVisible()
      await expect(card.getByRole('button', { name: /^(Review|View diff)$/ })).toHaveCount(0)
      await expandSmallCard(card)
      await expect(fileRow(card, 'notes.md')).toBeVisible()
      await captureShowing(page, testInfo, 'turn-card-view-only', card)
    } finally {
      await quirky?.dispose()
      standIn.dispose()
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
