// The producer guide as agents follow it: `quirky view guide --example <name>`, then
// `quirky view open`, from Claude and from Codex, on a profile where Pi-Bolt was never installed.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import { buildShellCommandFromArgv } from '../../src/shared/tui-agent-startup-shell'
import { answerRows, composerText, showChatTab } from './helpers/decision-card-chat'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatStopButton } from './helpers/native-chat-view'
import { capture } from './helpers/plugin-agent-chat-steps'
import { expect } from './helpers/quirky-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/quirky-restart'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

const AGENTS = ['claude', 'codex'] as const

async function say(page: Page, chat: Locator, text: string): Promise<void> {
  await chatComposer(chat).click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

/** The agent finished the turn that opened the example, so an answer starts a turn of its own. */
async function openExample(page: Page, chat: Locator, name: 'choice' | 'form'): Promise<Locator> {
  await say(page, chat, `Open the guide ${name}`)
  await expect(chat.getByText(`Opened the guide ${name}.`)).toBeVisible({ timeout: 90_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
  return chat.locator('[data-view-card]')
}

async function expectAnswered(card: Locator): Promise<void> {
  await expect(card.locator('[data-view-answer="answered"]')).toBeVisible()
  await expect(card.getByRole('definition')).toHaveText(['Beta', '3', 'Yes'])
  await expect(card.locator('[data-view-control]')).toHaveCount(0)
}

test('the guide form reads the same from Claude and Codex, takes one answer each, and replays after a restart', async ({
  claudeStub,
  launchEnv,
  testRepoPath
}, testInfo) => {
  test.setTimeout(360_000)
  const codexDir = await mkdtemp(join(tmpdir(), 'quirky-e2e-guide-codex-'))
  const codexCommand = join(codexDir, 'codex')
  const stub = resolve('tests/e2e/fixtures/structured-codex-guide-stub.cjs')
  const wrapper = buildShellCommandFromArgv([process.execPath, stub, codexDir])
  await writeFile(codexCommand, `#!/bin/sh\nexec ${wrapper} "$@"\n`, { mode: 0o700 })
  const session = createRestartSession(testInfo, { PATH: launchEnv.PATH ?? '' })
  let app: ElectronApplication | undefined
  try {
    const launched = await session.launch()
    app = launched.app
    const { page } = launched
    const worktreeId = await attachRepoAndOpenTerminal(page, testRepoPath)
    await waitForSessionReady(page)
    await page.evaluate(
      async (agentCmdOverrides) => {
        await window.__store?.getState().updateSettings({ agentCmdOverrides })
      },
      {
        claude: buildFakeAgentCommandOverride(claudeStub.command),
        codex: buildFakeAgentCommandOverride(codexCommand)
      }
    )
    const plugins = await page.evaluate(() => window.api.plugins.list())
    expect(JSON.stringify(plugins)).not.toContain('pi-bolt')

    const chats: { agent: (typeof AGENTS)[number]; sessionId: string }[] = []
    for (const agent of AGENTS) {
      const sessionId = await createChatOnHost(page, worktreeId, agent)
      chats.push({ agent, sessionId })
      const chat = await showChatTab(page, worktreeId, sessionId)
      const card = await openExample(page, chat, 'form')

      await expect(card).toHaveCount(1)
      await expect(card.getByRole('heading', { name: 'Release plan' })).toBeVisible()
      for (const name of ['Beta', 'Stable', 'Yes', 'No']) {
        await expect(card.getByRole('radio', { name, exact: true })).toBeEnabled()
      }
      await capture(page, testInfo, `guide-form-${agent}`)
      await card.getByRole('radio', { name: 'Beta' }).check()
      await card.getByRole('textbox', { name: 'Days to bake?' }).fill('3')
      await card.getByRole('radio', { name: 'Yes', exact: true }).check()
      await card.getByRole('button', { name: 'Use this plan' }).click()

      await expectAnswered(card)
      await expect(answerRows(chat)).toHaveCount(1)
      await expect(answerRows(chat)).toContainText('My answer to "Release plan": Use this plan')
      // A quit before the agent takes the answer would test recovery, not replay.
      await expect(card.getByRole('status')).toContainText('The agent has it.')
    }

    await session.close(app)
    app = undefined
    const relaunched = await session.launch()
    app = relaunched.app
    await waitForSessionReady(relaunched.page)
    await relaunched.page.evaluate(
      (id) => window.__store?.getState().setActiveWorktree(id),
      worktreeId
    )
    for (const { agent, sessionId } of chats) {
      const history = await showChatTab(relaunched.page, worktreeId, sessionId)
      await expectAnswered(history.locator('[data-view-card]'))
      await expect(answerRows(history)).toHaveCount(1)
      await capture(relaunched.page, testInfo, `guide-form-${agent}-after-restart`)
    }
  } finally {
    await session.dispose(app)
    await rm(codexDir, { recursive: true, force: true })
  }
})

test('turning off answers from cards leaves history, HTML pages and ordinary replies working', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.setTimeout(240_000)
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (claude) => {
    await window.__store?.getState().updateSettings({ agentCmdOverrides: { claude } })
  }, buildFakeAgentCommandOverride(claudeStub.command))

  const before = await createChatOnHost(page, worktreeId)
  const answered = await showChatTab(page, worktreeId, before)
  const card = await openExample(page, answered, 'choice')
  await card.getByRole('button', { name: 'Keep it' }).click()
  await expect(card.locator('[data-chosen]')).toHaveText('Keep it')

  await page.evaluate(() => {
    const store = window.__store?.getState()
    store?.openSettingsTarget({ pane: 'chat', repoId: null, sectionId: 'chat-card-answers' })
    store?.openSettingsPage()
  })
  const toggle = page.getByRole('switch', { name: 'Toggle answers from cards' })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect
    .poll(() => page.evaluate(async () => (await window.api.settings.get()).nativeChatViewReplies))
    .toBe(false)
  await capture(page, testInfo, 'answers-from-cards-off')
  await page.evaluate(() => window.__store?.getState().setActiveView('terminal'))

  const after = await createChatOnHost(page, worktreeId)
  const chat = await showChatTab(page, worktreeId, after)
  const readOnly = await openExample(page, chat, 'choice')
  // the agent was told the card takes no answer, so it asked in words as well
  await expect(
    chat.getByText('Shrink the login bundle: lazy-load zxcvbn, or keep it as it is?')
  ).toBeVisible()
  await expect(readOnly.locator('[data-view-answer="inactive"]')).toContainText(
    'Reply in a message.'
  )
  await expect(readOnly.getByRole('button', { name: 'Keep it' })).toBeDisabled()
  await capture(page, testInfo, 'choice-with-answers-off')

  await say(page, chat, 'Keep it as it is')
  await expect(chat.getByText('Stub reply.')).toBeVisible({ timeout: 30_000 })
  await expect(answerRows(chat)).toHaveCount(0)

  await say(page, chat, 'Show an HTML page')
  await expect(
    chat.frameLocator('iframe[title="Guide page"]').getByText('Drawn by a page of its own.')
  ).toBeVisible({ timeout: 30_000 })

  const history = await showChatTab(page, worktreeId, before)
  await expect(history.locator('[data-chosen]')).toHaveText('Keep it')
  await expect(answerRows(history)).toHaveCount(1)
  await expect(composerText(history)).toBeVisible()
})
