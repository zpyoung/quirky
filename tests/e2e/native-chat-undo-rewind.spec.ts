import type { Page } from '@stablyai/playwright-test'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type {} from '../../src/renderer/src/env'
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

test('restores the transcript and workspace files after a rewind and window reload', async ({
  quirkyPage: page,
  claudeStub
}) => {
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
})

test('requires a fresh file rewind approval after saving affected editor buffers', async ({
  quirkyPage: page,
  claudeStub,
  testRepoPath,
  registerPostElectronShutdownCleanup
}, testInfo) => {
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
  const openEditor = async () => {
    await openFileExplorer(page)
    await page
      .locator('[data-quirky-explorer-shell] [data-file-explorer-row]')
      .filter({ has: page.getByText(name, { exact: true }) })
      .dblclick()
    await expect(editor).toBeVisible({ timeout: 25_000 })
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
  await openEditor()
  await expectBuffer(siblingFile, siblingDisk)
  await append(siblingEdit)
  await expectBuffer(siblingFile, siblingDisk + siblingEdit)
  expect(await readFile(siblingFile, 'utf8')).toBe(siblingDisk)

  await selectWorktree(worktreeId)
  await tab.click()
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
  await openEditor()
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
  await page.evaluate(
    ({ path, text }) => {
      const probe = window.__monacoEditorE2E
      if (probe?.filePath !== path) {
        throw new Error('The affected editor must still be mounted')
      }
      probe.runLegacySetValueAppend(text)
    },
    { path: file, text: lateEdit }
  )
  const latest = after + firstEdit + lateEdit
  await expectBuffer(file, latest)
  await confirm.click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(saveNote, { exact: true })).toBeVisible()
  await expect(prompt).toBeVisible()
  await expect(reply).toBeVisible()
  expect(await readFile(file, 'utf8')).toBe(after + firstEdit)
  await expectBuffer(file, latest)

  await save(latest)
  await openRewind()
  await expect(files).toBeChecked()
  await confirm.click()
  await expect(prompt).toHaveCount(0)
  await expect(reply).toHaveCount(0)
  await expect.poll(() => readFile(file, 'utf8')).toBe(before)
  await expect(editor.locator('.view-lines')).toHaveText(before)
  expect(await readFile(siblingFile, 'utf8')).toBe(siblingDisk)
  await selectWorktree(secondary.id)
  await expect(page.locator('.editor-header-path:visible')).toContainText(secondary.path)
  await expect(editor.locator('.view-lines')).toHaveText(siblingDisk + siblingEdit)
})
