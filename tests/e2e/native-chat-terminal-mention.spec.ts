import { join } from 'node:path'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { SUPPORTED, createChatOnHost, test } from './helpers/structured-claude-stub'
import { quirkyCliResult } from './helpers/compiled-quirky-cli'
import {
  CODEX_IDLE_TITLE,
  CODEX_WORKING_TITLE,
  createMailPaneAgent
} from './helpers/orchestration-mail-pane-agent'
import type { AgentMentionListResult } from '../../src/shared/agent-mention-types'
import type { RuntimeTerminalListResult } from '../../src/shared/runtime-types'
import type { AgentLaunchResult } from '../../src/shared/agent-launch-intent'
import { RuntimeClient } from '../../src/cli/runtime-client'

const FIRST_PING = 'Check the queue\nthen reply here.'
const SECOND_PING = 'Second ping while the title stays idle.'
const REPLY = 'I checked the queue.'
const PASTE_BEGIN = '\x1b[200~'
const PASTE_SUBMIT = '\x1b[201~\r'

test('submits terminal mentions as individual turns and shows the CLI reply outside chat turns', async ({
  quirkyPage: page,
  electronApp,
  claudeStub
}) => {
  test.skip(!SUPPORTED, 'the structured test CLI fixture requires a POSIX shell')
  test.setTimeout(90_000)
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const client = new RuntimeClient(profile, 10_000, null, null)
  const agent = createMailPaneAgent({
    replyToUserPing: {
      cliPath: join(process.cwd(), 'out', 'cli', 'index.js'),
      profile,
      text: REPLY
    }
  })
  agent.setTitle(CODEX_WORKING_TITLE)
  await page.evaluate(
    async ({ codex, claude }) => {
      await window.__store?.getState().updateSettings({ agentCmdOverrides: { codex, claude } })
    },
    { codex: agent.launchCommand, claude: buildFakeAgentCommandOverride(claudeStub.command) }
  )
  const launched = await quirkyCliResult<AgentLaunchResult>(
    profile,
    [
      'agent',
      'launch',
      '--agent',
      'codex',
      '--surface',
      'terminal',
      '--worktree',
      `id:${worktreeId}`
    ],
    20_000
  )
  if (launched.outcome.kind !== 'terminal') {
    throw new Error(`Expected a terminal, got ${launched.outcome.kind}`)
  }
  const terminal = launched.outcome.handle
  const readTitle = async () =>
    (await client.call<RuntimeTerminalListResult>('terminal.list')).result.terminals.find(
      ({ handle }) => handle === terminal
    )?.title
  await expect.poll(readTitle, { timeout: 20_000 }).toBe(CODEX_WORKING_TITLE)

  const handles = () =>
    quirkyCliResult<AgentMentionListResult>(profile, ['chat', 'handles'], 10_000)
  await expect
    .poll(async () =>
      (await handles()).agents.find(({ terminalHandle }) => terminalHandle === terminal)
    )
    .toMatchObject({ kind: 'terminal', agent: 'codex' })
  const named = (await handles()).agents.find(({ terminalHandle }) => terminalHandle === terminal)
  if (!named) {
    throw new Error('The CLI stopped listing the live terminal agent')
  }

  const sessionId = await createChatOnHost(page, worktreeId)
  const readTabId = () =>
    page.evaluate(
      ({ worktreeId, sessionId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === sessionId)?.id,
      { worktreeId, sessionId }
    )
  await expect.poll(readTabId).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`).click()
  const chat = chatView(page)
  const composer = chatComposer(chat)
  const send = chatSendButton(chat)
  const sendText = async (text: string) => {
    await composer.click()
    await page.keyboard.insertText(text)
    await send.click()
  }
  const outgoing = chat.locator('[data-chat-row="mention"][data-mention-direction="outgoing"]')
  const frames = () =>
    agent
      .readStdin()
      .split(PASTE_BEGIN)
      .slice(1)
      .flatMap((fragment) => {
        const end = fragment.indexOf(PASTE_SUBMIT)
        return end === -1 ? [] : [fragment.slice(0, end)]
      })

  await sendText(`@@${named.handle} ${FIRST_PING}`)
  await expect(outgoing).toContainText('sending')
  await expect(chat.locator('[data-turn-key]')).toHaveCount(0)
  expect(frames()).toEqual([])
  agent.setTitle(CODEX_IDLE_TITLE)
  await expect.poll(readTitle).toBe(CODEX_IDLE_TITLE)
  await expect.poll(frames, { timeout: 12_000 }).toEqual([expect.stringContaining(FIRST_PING)])
  await expect
    .poll(() => agent.readLedger().find(({ event }) => event === 'ping-reply')?.code)
    .toBe(0)
  await expect(chat.locator('[data-mention-direction="incoming"]')).toContainText(REPLY)
  await expect(chat.locator('[data-turn-key]')).toHaveCount(0)

  // A new ping after delivery waits for a title transition or the no-transition fallback.
  await sendText(`@@${named.handle} ${SECOND_PING}`)
  await expect(outgoing.last()).toContainText('sending')
  expect(frames()).toHaveLength(1)
  await expect
    .poll(frames, { timeout: 25_000 })
    .toEqual([expect.stringContaining(FIRST_PING), expect.stringContaining(SECOND_PING)])
  await expect(outgoing.last()).toContainText('delivered')

  await sendText('Start one ordinary chat turn')
  await expect(chat.getByText('Stub reply.')).toBeVisible({ timeout: 20_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
  await expect(chat.locator('[data-turn-key]')).toHaveCount(1)
  await expect(chat.locator('[data-turn-key] [data-chat-row="mention"]')).toHaveCount(0)
})
