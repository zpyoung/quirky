import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { needsYouItemSchema } from '../../src/shared/rpc-contract/needs-you-params'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer } from './helpers/native-chat-view'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost } from './helpers/structured-claude-stub'
import {
  captureAvatarWorkspace,
  openAvatarWorkspace,
  test,
  WORKSPACE_SHORTCUT,
  workspacePanel
} from './helpers/avatar-workspace'

const NEWS = 'Pando notes are already in the code.'

test('agent answers leave the avatar news in place', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  const directory = path.dirname(claudeStub.launchLog)
  const originalCommand = await readFile(claudeStub.command, 'utf8')
  await writeFile(
    path.join(directory, 'avatar-refresh.json'),
    JSON.stringify({ question: 'unused refresh trigger', answer: NEWS, otherReply: NEWS })
  )
  const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`
  await writeFile(
    claudeStub.command,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(process.cwd(), 'tests/e2e/fixtures/avatar-refresh-claude-stub.cjs'))} ${quote(claudeStub.launchLog)} "$@"\n`
  )
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const command = buildFakeAgentCommandOverride(claudeStub.command)
  await page.evaluate(async (command) => {
    const state = window.__store?.getState()
    if (!state) {
      throw new Error('Quirky store is unavailable')
    }
    await state.updateSettingsOrThrow({
      agentCmdOverrides: { claude: command },
      tabAutoGenerateTitle: false,
      avatar: { enabled: false, engine: { agent: 'claude', model: null }, fallback: null }
    })
    const enabled = await window.api.runtime.call({
      method: 'avatar.setEnabled',
      params: { enabled: true }
    })
    if (!enabled.ok) {
      throw new Error(JSON.stringify(enabled))
    }
  }, command)
  await openAvatarWorkspace(page)
  const pane = page.getByTestId('avatar-pane')
  const composer = pane.getByRole('textbox', { name: 'Message', exact: true })
  // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
  await expect(pane.getByText('Ready to watch your jobs.', { exact: true })).toBeVisible({
    timeout: 60_000
  })
  await composer.fill('Where are my Pando notes?')
  await composer.press('Enter')
  // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
  await expect(pane.getByText(NEWS, { exact: true })).toBeVisible({ timeout: 30_000 })
  const turnsBefore = await readFile(`${claudeStub.launchLog}.avatar-turns`, 'utf8')

  await writeFile(claudeStub.command, originalCommand)
  const sessionId = await createChatOnHost(page, worktreeId)
  const readTabId = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
  await expect.poll(readTabId, { timeout: 30_000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`).click()
  const chat = page
    .locator('[data-chat-view-surface="tab"]:visible [data-native-chat-root="true"]')
    .filter({
      has: page.locator('[aria-placeholder^="Message Claude"]')
    })
  await page.keyboard.press(WORKSPACE_SHORTCUT)
  // SAFETY: the floating conversation must not cover the main agent's composer during its replies.
  await expect(workspacePanel(page)).toHaveCount(0)
  for (let index = 0; index < 4; index += 1) {
    await chatComposer(chat).fill('Ask before running the preflight')
    await chatComposer(chat).press('Enter')
    let itemId: string | undefined
    // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
    await expect
      .poll(
        async () => {
          const reply = await page.evaluate(() =>
            window.api.runtime.call({ method: 'needsYou.snapshot', params: {} })
          )
          if (!reply.ok) {
            throw new Error(JSON.stringify(reply))
          }
          const snapshot = z.object({ items: z.array(needsYouItemSchema) }).parse(reply.result)
          itemId = snapshot.items.find(
            (item) =>
              item.source.id === sessionId &&
              item.state !== 'resolved' &&
              item.kind === 'chat-prompt'
          )?.id
          return itemId
        },
        { timeout: 30_000 }
      )
      .toBeTruthy()
    if (!itemId) {
      throw new Error('The agent permission was not recorded')
    }
    const reply = await page.evaluate(
      (itemId) =>
        window.api.runtime.call({
          method: 'needsYou.answer',
          params: { itemId, optionId: 'allow', surface: 'desktop' }
        }),
      itemId
    )
    // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
    expect(reply).toMatchObject({ ok: true })
    // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
    await expect(chat.getByText('Preflight approved.', { exact: true })).toHaveCount(index + 1, {
      timeout: 30_000
    })
    await openAvatarWorkspace(page)
    // SAFETY: agent answers must preserve the news in the same workspace conversation.
    await expect(pane.getByText(NEWS, { exact: true })).toBeVisible()
    if (index < 3) {
      // SAFETY: a focused Avatar composer must not swallow the global workspace toggle.
      await composer.focus()
      await expect(composer).toBeFocused()
      await page.keyboard.press(WORKSPACE_SHORTCUT)
      // SAFETY: each following answer is made in the real main agent, with the overlay out of its way.
      await expect(workspacePanel(page)).toHaveCount(0)
    }
  }
  // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
  await expect
    .poll(() => readFile(`${claudeStub.launchLog}.avatar-turns`, 'utf8'))
    .toBe(turnsBefore)
  // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
  await expect(pane.getByText(/Noted: you|<inbox-batch/)).toHaveCount(0)
  // SAFETY: only the supported literal appearance settings are parameterized.
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(
      (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
      theme
    )
    // SAFETY: verify the actual rendered conversation or runtime result through the workspace route.
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
    await captureAvatarWorkspace(page, testInfo, `avatar-agent-answers-quiet-${theme}`)
  }
})
