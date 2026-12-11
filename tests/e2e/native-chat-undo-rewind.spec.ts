import type { Locator, Page } from '@stablyai/playwright-test'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type {} from '../../src/renderer/src/env'
import fr from '../../src/renderer/src/i18n/locales/fr.json'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { openFileExplorer } from './helpers/file-explorer'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'

const rewindPrompt = 'A turn to restore'

async function sendRewindTurn(page: Page, worktreeId: string, command: string) {
  await page.evaluate(async (override) => {
    await window.__store?.getState().updateSettings({
      defaultTuiAgent: 'claude',
      agentCmdOverrides: { claude: override }
    })
  }, buildFakeAgentCommandOverride(command))
  const sessionId = await createChatOnHost(page, worktreeId)
  const readTabId = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(readTabId, { timeout: 30_000 }).toBeTruthy()
  const tab = page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`)
  await tab.click()
  const chat = chatView(page)
  await chatComposer(chat).click()
  await page.keyboard.type(rewindPrompt)
  await chatSendButton(chat).click()
  const reply = chat.getByText('Stub reply.', { exact: true })
  await expect(reply).toBeVisible({ timeout: 30_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
  const userRow = chat.locator('[data-chat-row="user"]')
  const prompt = userRow.getByText(rewindPrompt, { exact: true })
  const openRewind = async () => {
    await prompt.hover()
    await userRow.getByRole('button', { name: 'Rewind to here', exact: true }).click()
  }
  return { chat, tab, prompt, reply, openRewind }
}

async function focusEditorSplit(page: Page, worktreeId: string, tab: Locator): Promise<void> {
  await page.evaluate(
    ({ id, tabId }) => {
      const state = window.__store?.getState()
      const chatTab = state?.unifiedTabsByWorktree[id]?.find((candidate) => candidate.id === tabId)
      const group = chatTab && state?.createEmptySplitGroup(id, chatTab.groupId, 'right')
      if (!state || !group) {
        throw new Error('Could not open an editor group beside the chat')
      }
      state.focusGroup(id, group)
    },
    { id: worktreeId, tabId: await tab.getAttribute('data-tab-id') }
  )
}

async function openRewindEditor(page: Page, name: string): Promise<Locator> {
  await openFileExplorer(page)
  await page
    .locator('[data-quirky-explorer-shell] [data-file-explorer-row]')
    .filter({ has: page.getByText(name, { exact: true }) })
    .dblclick()
  const editor = page.locator('.monaco-editor:visible')
  await expect(editor).toBeVisible({ timeout: 25_000 })
  return editor
}

test('restores a current rewind after reload and explains expiry after later chat activity', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.setTimeout(90_000)
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const workspacePath = await page.evaluate((id) => {
    const worktrees = window.__store?.getState().worktreesByRepo ?? {}
    return Object.values(worktrees)
      .flat()
      .find((worktree) => worktree.id === id)?.path
  }, worktreeId)
  if (!workspacePath) {
    throw new Error('The rewind fixture has no worktree on disk')
  }
  const file = join(workspacePath, 'rewind-undo.txt')
  await writeFile(file, 'before the turn')
  const { chat, tab, prompt, reply, openRewind } = await sendRewindTurn(
    page,
    worktreeId,
    claudeStub.command
  )
  const header = chat.locator('header:has(> h2)')
  const expired = header.getByText('Undo expired after new chat activity.', { exact: true })
  await expect(expired).toHaveCount(0)
  await writeFile(file, 'after the turn')
  await openRewind()
  await expect(page.getByRole('checkbox', { name: 'Also rewind workspace files' })).toBeChecked()
  await page.getByRole('button', { name: 'Rewind', exact: true }).click()
  await expect(prompt).toHaveCount(0)
  await expect(reply).toHaveCount(0)
  await expect.poll(() => readFile(file, 'utf8')).toBe('before the turn')

  await page.reload()
  await waitForSessionReady(page)
  await tab.click()
  const undo = chat.getByRole('button', { name: 'Undo chat rewind' })
  await undo.click({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Undo chat and file rewind', exact: true }).click()
  await expect(prompt).toBeVisible({ timeout: 30_000 })
  await expect(reply).toBeVisible()
  await expect.poll(() => readFile(file, 'utf8')).toBe('after the turn')
  await expect(undo).toHaveCount(0)

  await chat.getByRole('button', { name: 'Redo chat rewind', exact: true }).click()
  await page.getByRole('button', { name: 'Redo chat and file rewind', exact: true }).click()
  await expect(prompt).toHaveCount(0)
  await expect(reply).toHaveCount(0)
  await expect.poll(() => readFile(file, 'utf8')).toBe('before the turn')
  await expect(undo).toBeVisible()
  await expect(expired).toHaveCount(0)
  await header.screenshot({
    path: testInfo.outputPath('appearance-screenshots/header-undo-current.png'),
    animations: 'disabled'
  })

  const laterTurn = 'A new turn after rewinding'
  const laterFile = 'saved after the rewind, untouched by expiry'
  await writeFile(file, laterFile)
  await chatComposer(chat).click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type(laterTurn)
  await expect(chatComposer(chat)).toHaveText(laterTurn)
  await chatSendButton(chat).click()
  await expect(chat.getByText(laterTurn, { exact: true })).toBeVisible()
  await expect(reply).toBeVisible({ timeout: 30_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
  await expect(expired).toBeVisible()
  await expect(undo).toHaveCount(0)
  await expect(prompt).toHaveCount(0)
  expect(await readFile(file, 'utf8')).toBe(laterFile)
  await header.screenshot({
    path: testInfo.outputPath('appearance-screenshots/header-undo-expired.png'),
    animations: 'disabled'
  })
})

test('requires fresh approval for Rewind to here and localized header file restores', async ({
  quirkyPage: page,
  electronApp,
  claudeStub,
  testRepoPath,
  registerPostElectronShutdownCleanup
}, testInfo) => {
  test.setTimeout(180_000)
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const scopes = await page.evaluate((id) => {
    const worktrees = Object.values(window.__store?.getState().worktreesByRepo ?? {}).find(
      (entries) => entries.some((entry) => entry.id === id)
    )
    return {
      primary: worktrees?.find((entry) => entry.id === id),
      secondary: worktrees?.find((entry) => !entry.isMainWorktree)
    }
  }, worktreeId)
  const { primary, secondary } = scopes
  if (
    primary?.path !== testRepoPath ||
    !secondary ||
    dirname(secondary.path) !== dirname(testRepoPath) ||
    !basename(secondary.path).startsWith('quirky-e2e-worktree-')
  ) {
    throw new Error('Expected the seeded scratch repository and its sibling worktree')
  }

  const name = 'rewind-editor-guard.txt'
  const file = join(primary.path, name)
  const siblingFile = join(secondary.path, name)
  const before = 'checkpoint bytes'
  const after = 'current disk bytes'
  const siblingDisk = 'other worktree disk bytes'
  const siblingEdit = ' (other worktree draft)'
  const firstEdit = ' (affected draft)'
  const lateEdit = ' (edit after preview)'
  const saveNote = 'Save your open edits before rewinding workspace files, or rewind just the chat.'
  registerPostElectronShutdownCleanup(async () => {
    await rm(file, { force: true })
    await rm(siblingFile, { force: true })
  })
  await writeFile(file, before)
  await writeFile(siblingFile, siblingDisk)
  const { tab, prompt, reply, openRewind } = await sendRewindTurn(
    page,
    worktreeId,
    claudeStub.command
  )
  await writeFile(file, after)

  const editor = page.locator('.monaco-editor:visible')
  const expectBuffer = async (filePath: string, value: string) => {
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const probe = window.__monacoEditorE2E
            return probe ? { path: probe.filePath, text: probe.snapshot().valueTail } : null
          }),
        { timeout: 25_000 }
      )
      .toEqual({ path: filePath, text: value })
  }
  const append = async (text: string) => {
    await editor.click()
    await page.keyboard.press('End')
    await page.keyboard.type(text)
  }
  const save = async (expected: string) => {
    await editor.click()
    await page.keyboard.press('ControlOrMeta+S')
    await expect.poll(() => readFile(file, 'utf8')).toBe(expected)
  }
  const selectWorktree = async (id: string) => {
    await page
      .getByRole('listbox', { name: 'Worktrees' })
      .locator(`[role="option"][data-worktree-id=${JSON.stringify(id)}]`)
      .locator('[data-worktree-card-surface]')
      .click()
    await expect.poll(() => waitForActiveWorktree(page)).toBe(id)
  }

  await selectWorktree(secondary.id)
  await openRewindEditor(page, name)
  await expectBuffer(siblingFile, siblingDisk)
  await append(siblingEdit)
  await expectBuffer(siblingFile, siblingDisk + siblingEdit)
  expect(await readFile(siblingFile, 'utf8')).toBe(siblingDisk)

  await selectWorktree(worktreeId)
  await tab.click()
  await focusEditorSplit(page, worktreeId, tab)
  await openRewindEditor(page, name)
  await expectBuffer(file, after)
  await append(firstEdit)
  await expectBuffer(file, after + firstEdit)

  const dialog = page.getByRole('dialog', { name: 'Rewind to here?' })
  const files = dialog.getByRole('checkbox', { name: 'Also rewind workspace files' })
  const confirm = dialog.getByRole('button', { name: 'Rewind', exact: true })
  await openRewind()
  await expect(files).toBeDisabled()
  await expect(files).not.toBeChecked()
  await expect(dialog.getByText(saveNote)).toBeVisible()
  await dialog.screenshot({
    path: testInfo.outputPath('appearance-screenshots/rewind-unsaved-editor.png'),
    animations: 'disabled'
  })
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(prompt).toBeVisible()
  expect(await readFile(file, 'utf8')).toBe(after)
  await expectBuffer(file, after + firstEdit)

  await save(after + firstEdit)
  await openRewind()
  await expect(files).toBeEnabled()
  await expect(files).toBeChecked()
  // The modal traps keyboard focus. Deliver the late edit through the mounted Monaco model.
  const setReviewEdit = (text: string | null) =>
    page.evaluate(
      ({ path, text }) => {
        const probe = window.__monacoEditorE2E
        if (probe?.filePath !== path) {
          throw new Error('The affected editor must still be mounted')
        }
        if (text === null) {
          probe.restoreLegacySetValueControl()
        } else {
          probe.runLegacySetValueAppend(text)
        }
      },
      { path: file, text }
    )
  await setReviewEdit(lateEdit)
  const latest = after + firstEdit + lateEdit
  await expectBuffer(file, latest)
  await confirm.click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(saveNote, { exact: true })).toBeVisible()
  await expect(prompt).toBeVisible()
  await expect(reply).toBeVisible()
  expect(await readFile(file, 'utf8')).toBe(after + firstEdit)
  await expectBuffer(file, latest)

  await setReviewEdit(null)
  await append(lateEdit)
  await save(latest)
  await openRewind()
  await expect(files).toBeChecked()
  await confirm.click()
  await expect(prompt).toHaveCount(0)
  await expect(reply).toHaveCount(0)
  await expect.poll(() => readFile(file, 'utf8')).toBe(before)
  await expect(editor.locator('.view-lines')).toHaveText(before)

  const header = fr.components.chat.header
  await page.evaluate(() => window.__store?.getState().updateSettingsOrThrow({ uiLanguage: 'fr' }))
  const undo = page.getByRole('button', { name: header.undoRewind, exact: true })
  const redo = page.getByRole('button', { name: header.redoRewind, exact: true })
  const undoDialog = page.getByRole('dialog', { name: header.undoRewind, exact: true })
  const redoDialog = page.getByRole('dialog', { name: header.redoRewind, exact: true })
  const undoConfirm = undoDialog.getByRole('button', {
    name: header.undoRewindAndFiles,
    exact: true
  })
  const redoConfirm = redoDialog.getByRole('button', {
    name: header.redoRewindAndFiles,
    exact: true
  })

  await append(firstEdit)
  await expectBuffer(file, before + firstEdit)
  await undo.click()
  await expect(page.getByText(header.rewindSaveEdits, { exact: true })).toBeVisible()
  await expect(undoDialog).toBeHidden()
  await expect(prompt).toHaveCount(0)
  expect(await readFile(file, 'utf8')).toBe(before)
  await expectBuffer(file, before + firstEdit)

  await save(before + firstEdit)
  await undo.click()
  await expect(undoConfirm).toBeVisible()
  await expect(undoDialog.getByText(header.undoRewindFilesNote, { exact: true })).toBeVisible()
  const win = await electronApp.browserWindow(page)
  expect(await win.evaluate((window) => [window.isVisible(), window.isFocused()])).toEqual([
    false,
    false
  ])
  const bounds = await undoDialog.boundingBox()
  if (!bounds) {
    throw new Error('The French undo confirmation is not visible')
  }
  const cancel = undoDialog.getByRole('button', {
    name: fr.components['native-chat'].rewind.cancel,
    exact: true
  })
  for (const button of [cancel, undoConfirm]) {
    const buttonBounds = await button.boundingBox()
    if (!buttonBounds) {
      throw new Error('A French undo action is not visible')
    }
    expect(buttonBounds.x).toBeGreaterThanOrEqual(bounds.x)
    expect(buttonBounds.x + buttonBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width)
  }
  const screenshot = testInfo.outputPath('appearance-screenshots/header-undo-review-fr.png')
  await mkdir(dirname(screenshot), { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { ...bounds, scale: 1 }
    })
    await writeFile(screenshot, Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
  await setReviewEdit(lateEdit)
  await expectBuffer(file, before + firstEdit + lateEdit)
  await undoConfirm.click()
  await expect(undoDialog).toBeHidden()
  await expect(prompt).toHaveCount(0)
  expect(await readFile(file, 'utf8')).toBe(before + firstEdit)
  await expectBuffer(file, before + firstEdit + lateEdit)

  await setReviewEdit(null)
  await append(lateEdit)
  await save(before + firstEdit + lateEdit)
  await undo.click()
  await undoConfirm.click()
  await expect(prompt).toBeVisible()
  await expect(reply).toBeVisible()
  await expect.poll(() => readFile(file, 'utf8')).toBe(latest)
  await expect(editor.locator('.view-lines')).toHaveText(latest)

  await redo.click()
  await expect(redoConfirm).toBeVisible()
  await setReviewEdit(lateEdit)
  await expectBuffer(file, latest + lateEdit)
  await setReviewEdit(null)
  await expectBuffer(file, latest)
  await expect
    .poll(() =>
      page.evaluate((path) => {
        const state = window.__store?.getState()
        const open = state?.openFiles.find((candidate) => candidate.filePath === path)
        return open && !open.isDirty && state?.editorDrafts[open.id] === undefined
      }, file)
    )
    .toBe(true)
  await redoConfirm.click()
  await expect(redoDialog).toBeHidden()
  await expect(page.getByText(header.rewindReviewAgain, { exact: true })).toBeVisible()
  await expect(prompt).toBeVisible()
  await expect(reply).toBeVisible()
  expect(await readFile(file, 'utf8')).toBe(latest)
  await expectBuffer(file, latest)

  await append(lateEdit)
  await save(latest + lateEdit)
  await redo.click()
  await redoConfirm.click()
  await expect(prompt).toHaveCount(0)
  await expect(reply).toHaveCount(0)
  await expect.poll(() => readFile(file, 'utf8')).toBe(before)
  await expect(editor.locator('.view-lines')).toHaveText(before)

  expect(await readFile(siblingFile, 'utf8')).toBe(siblingDisk)
  await page.evaluate(() => window.__store?.getState().updateSettingsOrThrow({ uiLanguage: 'en' }))
  await selectWorktree(secondary.id)
  await expect(page.locator('.editor-header-path:visible')).toContainText(secondary.path)
  await expect(editor.locator('.view-lines')).toHaveText(siblingDisk + siblingEdit)
})

test('chat-only header Undo and Redo leave an affected dirty editor alone', async ({
  quirkyPage: page,
  claudeStub,
  testRepoPath,
  registerPostElectronShutdownCleanup
}) => {
  test.setTimeout(90_000)
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const name = 'rewind-chat-only.txt'
  const file = join(testRepoPath, name)
  const disk = 'scratch disk contents'
  const draft = ' (unsaved chat-only control)'
  registerPostElectronShutdownCleanup(() => rm(file, { force: true }))
  await writeFile(file, disk)
  const { chat, tab, prompt, reply, openRewind } = await sendRewindTurn(
    page,
    worktreeId,
    claudeStub.command
  )
  await focusEditorSplit(page, worktreeId, tab)
  const editor = await openRewindEditor(page, name)
  await expect(editor.locator('.view-lines')).toHaveText(disk)
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.type(draft)
  await expect(editor.locator('.view-lines')).toHaveText(disk + draft)

  await openRewind()
  const rewind = page.getByRole('dialog', { name: 'Rewind to here?' })
  const files = rewind.getByRole('checkbox', { name: 'Also rewind workspace files' })
  await expect(files).toBeDisabled()
  await expect(files).not.toBeChecked()
  await rewind.getByRole('button', { name: 'Rewind', exact: true }).click()
  await expect(prompt).toHaveCount(0)
  await expect(reply).toHaveCount(0)

  await chat.getByRole('button', { name: 'Undo chat rewind', exact: true }).click()
  await expect(prompt).toBeVisible()
  await expect(reply).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Undo chat rewind', exact: true })).toBeHidden()
  expect(await readFile(file, 'utf8')).toBe(disk)
  await expect(editor.locator('.view-lines')).toHaveText(disk + draft)

  await chat.getByRole('button', { name: 'Redo chat rewind', exact: true }).click()
  await expect(prompt).toHaveCount(0)
  await expect(reply).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Redo chat rewind', exact: true })).toBeHidden()
  expect(await readFile(file, 'utf8')).toBe(disk)
  await expect(editor.locator('.view-lines')).toHaveText(disk + draft)
})
