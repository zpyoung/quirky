import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatSendButton, chatView } from './helpers/native-chat-view'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { SUPPORTED, test } from './helpers/structured-claude-stub'

test('Session History continues a subfolder CLI chat and opens its relative file', async ({
  electronApp,
  quirkyPage: page,
  seededRepoPath,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the Claude stub wrapper is POSIX-only')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const subfolder = path.join(realpathSync(seededRepoPath), 'continuation-subfolder')
  mkdirSync(subfolder)
  writeFileSync(path.join(subfolder, 'continuation-note.md'), 'Only in the subfolder\n')

  const home = await electronApp.evaluate(({ app }) => app.getPath('home'))
  const transcriptDir = path.join(
    home,
    '.claude',
    'projects',
    subfolder.replace(/[^a-zA-Z0-9]/g, '-')
  )
  mkdirSync(transcriptDir, { recursive: true })
  const sessionId = randomUUID()
  const title = 'Find the continuation note'
  const timestamp = new Date().toISOString()
  writeFileSync(
    path.join(transcriptDir, `${sessionId}.jsonl`),
    [
      {
        type: 'user',
        sessionId,
        cwd: subfolder,
        timestamp,
        message: { role: 'user', content: title }
      },
      {
        type: 'assistant',
        sessionId,
        cwd: subfolder,
        timestamp,
        message: {
          role: 'assistant',
          content: '[Open the continuation note](./continuation-note.md)'
        }
      }
    ]
      .map((row) => `${JSON.stringify(row)}\n`)
      .join('')
  )

  await page.evaluate(async (command) => {
    const state = window.__store?.getState()
    await state?.updateSettings({ agentCmdOverrides: { claude: command } })
    state?.setRightSidebarOpen(true)
    state?.setRightSidebarTab('vault')
    state?.setRightSidebarWidth(400)
  }, buildFakeAgentCommandOverride(claudeStub.command))
  await page.getByRole('button', { name: 'Agents', exact: true }).click()
  await page.getByRole('radio', { name: 'All', exact: true }).click()
  await page.getByRole('button', { name: 'Refresh Session History', exact: true }).click()
  await page.getByText(title, { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Resume in New Chat', exact: true }).click()

  const chat = chatView(page)
  await expect(chat.getByText(title, { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(chatSendButton(chat)).toBeDisabled()
  await expect
    .poll(() =>
      page.evaluate((workspaceId) => {
        const state = window.__store?.getState()
        const tab = state?.unifiedTabsByWorktree[workspaceId]?.find(
          (item) => item.contentType === 'agent-session'
        )
        return tab && state?.structuredSessionLaunchDirectoryByTabId[tab.id]?.launchDirectory
      }, worktreeId)
    )
    .toBe(subfolder)
  await chat.getByRole('button', { name: 'Open the continuation note', exact: true }).click()
  await expect
    .poll(() =>
      page.evaluate(
        (filePath) =>
          window.__store?.getState().openFiles.some((file) => file.filePath === filePath),
        path.join(subfolder, 'continuation-note.md')
      )
    )
    .toBe(true)
  await expect(page.getByText('Only in the subfolder', { exact: true })).toBeVisible()
})
