import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { AgentLaunchResult } from '../../src/shared/agent-launch-intent'
import type { AgentMentionListResult } from '../../src/shared/agent-mention-types'
import { isAgentMentionPingId } from '../../src/shared/agent-mention-types'
import {
  incomingMentionItemIdentity,
  outgoingMentionItemIdentity
} from '../../src/shared/agent-session-mention-item'
import { agentJournalItemKey } from '../../src/shared/agent-session-journal-item-key'
import type { RuntimeTerminalListResult } from '../../src/shared/runtime-types'
import { parsePaneKey } from '../../src/shared/stable-pane-id'
import { RuntimeClient } from '../../src/cli/runtime-client'
import { claudeSessionIdForQuirkySession } from '../../src/main/claude/claude-structured-session-id'
import { quirkyCliResult } from './helpers/compiled-quirky-cli'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatStopButton, chatView } from './helpers/native-chat-view'
import {
  CODEX_IDLE_TITLE,
  createMailPaneAgent,
  type MailPaneAgent
} from './helpers/orchestration-mail-pane-agent'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

const MARKER = 'QRK90_EXACT_PTY_LITERAL_MARKER'
const FIRST_PING = 'QRK186_FIRST_PING_INERT_MARKER'
const FIRST_PROMPT = 'Finish the first conversation turn.'
const REPLY = 'QRK90_EXPLICIT_HISTORICAL_REPLY'
const OWNER = 'exact-receiver'
const PASTE_BEGIN = '\x1b[200~'
const PASTE_END = '\x1b[201~\r'

function ownerProof(pane: RuntimeTerminalListResult['terminals'][number]) {
  const { handle, tabId, leafId, ptyId, incarnationId, title } = pane
  return { handle, tabId, leafId, ptyId, incarnationId, title }
}

test.use({
  trace: 'off',
  quirkyAppExtraArgs: ['--proxy-server=http://127.0.0.1:9'],
  quirkyAppExtraEnv: {
    HTTPS_PROXY: 'http://127.0.0.1:9',
    HTTP_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: 'localhost,127.0.0.1',
    NODE_USE_ENV_PROXY: '1'
  }
})

test('a first-message ping stays outside the turns and a historical reply keeps its exact owner', async ({
  quirkyPage: page,
  electronApp,
  claudeStub
}, testInfo) => {
  test.setTimeout(150_000)
  const evidence: Record<string, unknown> = {}
  const receipt = (key: string, value: unknown) => {
    evidence[key] = value
    writeFileSync(
      testInfo.outputPath('terminal-mention-receipts.json'),
      JSON.stringify(evidence, null, 2)
    )
  }
  const isHidden = () =>
    electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused())
    )
  expect(await isHidden()).toBe(true)
  expect(
    await electronApp.evaluate(({ session }) =>
      session.defaultSession.resolveProxy('https://api.openai.com/')
    )
  ).toBe('PROXY 127.0.0.1:9')
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const client = new RuntimeClient(profile, 10_000, null, null)
  const desktop = (method: string, params: object) =>
    page.evaluate((input) => window.api.runtime.call(input), { method, params })
  const handles = async () =>
    (await quirkyCliResult<AgentMentionListResult>(profile, ['chat', 'handles'], 10_000)).agents
  const terminals = async () =>
    (await client.call<RuntimeTerminalListResult>('terminal.list')).result.terminals
  const activate = async (sessionId: string) => {
    const tab = await page.waitForFunction(
      ({ sessionId, worktreeId }) =>
        window.__store
          ?.getState()
          .unifiedTabsByWorktree[worktreeId]?.find((row) => row.entityId === sessionId)?.id,
      { sessionId, worktreeId }
    )
    await page
      .locator(`[data-testid="sortable-tab"][data-tab-id="${await tab.jsonValue()}"]`)
      .click()
  }
  const readyPane = async (
    agent: MailPaneAgent,
    address: { tabId: string; leafId: string },
    matches: (row: RuntimeTerminalListResult['terminals'][number]) => boolean
  ) => {
    await expect.poll(() => agent.hasStarted()).toBe(true)
    const lookup = async () => (await terminals()).find(matches)
    await expect.poll(lookup, { timeout: 20_000 }).toMatchObject({
      tabId: address.tabId,
      leafId: address.leafId,
      orphaned: false,
      title: CODEX_IDLE_TITLE,
      connected: true,
      writable: true,
      worktreeId,
      incarnationId: expect.any(String)
    })
    const pane = await lookup()
    if (!pane?.ptyId || !pane.incarnationId) {
      throw new Error('Expected a live PTY and incarnation')
    }
    await expect
      .poll(async () => (await handles()).find((row) => row.terminalHandle === pane.handle))
      .toMatchObject({ kind: 'terminal', agent: 'codex', workspaceId: worktreeId })
    return { ...pane, ptyId: pane.ptyId, incarnationId: pane.incarnationId }
  }
  const prepareAgent = async () => {
    const agent = createMailPaneAgent({
      explicitReply: {
        cliPath: join(process.cwd(), 'out', 'cli', 'index.js'),
        profile,
        text: REPLY
      }
    })
    agent.setTitle(CODEX_IDLE_TITLE)
    await page.evaluate(
      async ({ codex, claude }) => {
        await window.__store?.getState().updateSettings({
          newChatEngine: { agent: 'claude' },
          defaultAgentOpensChat: true,
          agentCmdOverrides: { codex, claude }
        })
      },
      { codex: agent.launchCommand, claude: buildFakeAgentCommandOverride(claudeStub.command) }
    )
    return agent
  }
  const launch = async () => {
    const agent = await prepareAgent()
    const { outcome } = await quirkyCliResult<AgentLaunchResult>(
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
    const address =
      outcome.kind === 'terminal' && outcome.paneKey ? parsePaneKey(outcome.paneKey) : null
    if (!address) {
      throw new Error('Expected the compiled host to launch an exact terminal pane')
    }
    const pane = await readyPane(agent, address, (row) => row.handle === outcome.handle)
    return { agent, pane }
  }
  const primary = await launch()
  const unrelated = await launch()
  expect(primary.pane.ptyId).not.toBe(unrelated.pane.ptyId)
  expect(primary.pane.incarnationId).not.toBe(unrelated.pane.incarnationId)
  await quirkyCliResult(profile, ['chat', 'handle', primary.pane.handle, OWNER], 10_000)
  expect((await handles()).filter((row) => row.handle === OWNER)).toMatchObject([
    { terminalHandle: primary.pane.handle, kind: 'terminal', agent: 'codex' }
  ])
  receipt('listing', { primary: ownerProof(primary.pane), unrelated: ownerProof(unrelated.pane) })

  const unrelatedChat = await createChatOnHost(page, worktreeId)
  await activate(unrelatedChat)
  const launchMenu = page.getByRole('button', { name: 'New agent', exact: true })
  await launchMenu.click()
  await page.getByRole('menuitem', { name: 'New agent', exact: true }).press('ArrowRight')
  const picker = page.locator('[data-agent-launch-picker]')
  const chatMode = picker.getByRole('button', { name: 'Chat', exact: true })
  await expect(chatMode).toHaveAttribute('aria-pressed', 'true')
  const done = picker.getByRole('button', { name: 'Done', exact: true })
  await expect(done).toBeEnabled()
  await done.press('Enter')
  const draft = await page.waitForFunction(
    ({ worktreeId, unrelatedChat }) =>
      window.__store
        ?.getState()
        .unifiedTabsByWorktree[worktreeId]?.find(
          (tab) => tab.contentType === 'agent-session' && tab.entityId !== unrelatedChat
        )?.entityId,
    { worktreeId, unrelatedChat }
  )
  const originalChat = await draft.jsonValue()
  if (!originalChat) {
    throw new Error('New Chat did not assign the draft a session ID')
  }
  const originProviderId = claudeSessionIdForQuirkySession(originalChat)
  const originLaunches = () =>
    existsSync(claudeStub.launchLog)
      ? readFileSync(claudeStub.launchLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => z.object({ args: z.array(z.string()) }).parse(JSON.parse(line)).args)
          .filter(
            (args) =>
              args.includes(originProviderId) ||
              args.includes(`--session-id=${originProviderId}`) ||
              args.includes(`--resume=${originProviderId}`)
          )
      : []
  const describeOrigin = async () =>
    (await handles()).find((row) => row.kind === 'structured' && row.sessionId === originalChat)
  expect(await describeOrigin()).toBeUndefined()
  const item = (sessionId: string, itemId: string) =>
    desktop('agentSession.item', { sessionId, itemId })
  const chat = chatView(page).filter({ visible: true })
  const outgoing = chat.locator('[data-chat-row="mention"][data-mention-direction="outgoing"]')
  const firstPing = outgoing.filter({ hasText: FIRST_PING })
  const laterPing = outgoing.filter({ hasText: MARKER })
  const incoming = chat.locator('[data-chat-row="mention"][data-mention-direction="incoming"]')
  const turns = chat.locator('[data-turn-key]')
  const initialBytes = primary.agent.readStdin()
  const unrelatedBefore = unrelated.agent.readStdin()
  await page.keyboard.press('Escape')
  await expect(launchMenu).toHaveAttribute('aria-expanded', 'false')
  const composer = chatComposer(chat)
  const send = async (text: string) => {
    await composer.click()
    await page.keyboard.insertText(text)
    await composer.press('Enter')
  }
  const log = chat.getByRole('log', { name: 'Chat' })
  const order = log.locator(':scope > section[data-turn-key], :scope > [data-chat-row="mention"]')
  const first = turns.first()
  const rewind = chat.getByRole('button', { name: 'Rewind to here', exact: true })
  await expect(turns).toHaveCount(0)
  expect(originLaunches()).toEqual([])
  await send(`@@${OWNER} ${FIRST_PING}`)
  await expect(firstPing.getByText('· delivered', { exact: true })).toBeVisible()
  await expect(firstPing.getByText(`To @@${OWNER}`, { exact: true })).toBeVisible()
  await expect(firstPing.getByText(FIRST_PING, { exact: true })).toBeVisible()
  await expect(log.locator('[data-chat-row]')).toHaveCount(1)
  await expect(order).toHaveCount(1)
  await expect(order.first()).toHaveAttribute('data-mention-direction', 'outgoing')
  await expect(turns).toHaveCount(0)
  await expect(chat.getByText(/No reply|Working for/)).toHaveCount(0)
  await expect(chat).toHaveAttribute('data-native-chat-working', 'false')
  await expect(chatStopButton(chat)).toHaveCount(0)
  await expect(rewind).toHaveCount(0)
  expect(originLaunches()).toEqual([])
  expect(unrelated.agent.readStdin()).toBe(unrelatedBefore)
  await expect.poll(() => primary.agent.readStdin().slice(initialBytes.length)).toContain(PASTE_END)
  const primaryBefore = primary.agent.readStdin()
  const firstFrame = primaryBefore.slice(initialBytes.length)
  expect(firstFrame.startsWith(PASTE_BEGIN)).toBe(true)
  expect(firstFrame.endsWith(PASTE_END)).toBe(true)
  expect(firstFrame.split(PASTE_END)).toHaveLength(2)
  expect(firstFrame.split(FIRST_PING)).toHaveLength(2)
  const firstPingId = / --reply-to (ping_[\w-]+) --text /.exec(firstFrame)?.[1]
  if (!isAgentMentionPingId(firstPingId)) {
    throw new Error('The initial PTY frame did not name its exact ping')
  }
  const firstItemId = agentJournalItemKey(outgoingMentionItemIdentity(firstPingId))
  const history = await desktop('agentSession.history', {
    sessionId: originalChat,
    direction: 'tail'
  })
  expect(history).toMatchObject({
    ok: true,
    result: {
      ok: true,
      page: {
        sessionId: originalChat,
        submissions: [],
        latestTurn: null,
        items: [
          {
            itemId: firstItemId,
            turnScope: { kind: 'thread' },
            body: {
              kind: 'mention',
              direction: 'outgoing',
              pingId: firstPingId,
              text: FIRST_PING,
              origin: 'user',
              peer: { handle: OWNER, terminalHandle: primary.pane.handle }
            }
          }
        ]
      }
    }
  })
  expect(await item(unrelatedChat, firstItemId)).toMatchObject({ ok: true, result: { item: null } })
  const origin = await describeOrigin()
  if (!origin) {
    throw new Error('The ping did not publish the originally selected chat')
  }
  expect(await isHidden()).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('terminal-mention-first-message.png') })
  receipt('firstMessagePing', {
    history,
    firstFrame,
    originLaunches: originLaunches(),
    rewindControls: await rewind.count(),
    hidden: true
  })

  await send(FIRST_PROMPT)
  await expect(first.getByText(FIRST_PROMPT, { exact: true })).toBeVisible()
  await expect(first.getByText('Stub reply.', { exact: true })).toBeVisible()
  await expect(first.locator('[data-chat-row="turn-footer"]')).toContainText('Worked for')
  await expect(turns).toHaveCount(1)
  await expect(rewind).toHaveCount(1)
  await expect(order.nth(0)).toHaveAttribute('data-mention-direction', 'outgoing')
  await expect(order.nth(1)).toHaveAttribute('aria-label', 'Turn 1')
  expect(originLaunches()).toHaveLength(1)
  expect(await isHidden()).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('terminal-mention-first-turn.png') })
  receipt('firstConversation', {
    originLaunches: originLaunches(),
    rewindControls: await rewind.count(),
    order: ['outgoing', 'Turn 1']
  })

  await send(`@@${OWNER} ${MARKER}`)
  await expect(laterPing.getByText('· delivered', { exact: true })).toBeVisible({ timeout: 25_000 })
  await expect(turns).toHaveCount(1)
  await expect(first.locator('[data-chat-row="mention"]')).toHaveCount(0)
  const primaryBytes = () => primary.agent.readStdin().slice(primaryBefore.length)
  await expect.poll(primaryBytes).toContain(PASTE_END)
  const acceptedFrame = primaryBytes()
  expect(acceptedFrame.startsWith(PASTE_BEGIN)).toBe(true)
  expect(acceptedFrame.endsWith(PASTE_END)).toBe(true)
  expect(acceptedFrame.split(PASTE_END)).toHaveLength(2)
  expect(acceptedFrame.split(PASTE_BEGIN)).toHaveLength(2)
  expect(acceptedFrame.split(MARKER)).toHaveLength(2)
  expect(unrelated.agent.readStdin()).toBe(unrelatedBefore)
  const pingId = / --reply-to (ping_[\w-]+) --text /.exec(acceptedFrame)?.[1]
  if (!isAgentMentionPingId(pingId)) {
    throw new Error('The PTY prompt did not include the historical reply address')
  }
  expect(pingId).not.toBe(firstPingId)
  const outgoingId = agentJournalItemKey(outgoingMentionItemIdentity(pingId))
  receipt('accepted', { pingId, frame: acceptedFrame, unrelatedBytes: 0 })

  // Let the renderer reopen the actual journal, then send while a different chat is selected.
  await page.reload()
  await waitForSessionReady(page)
  await activate(unrelatedChat)
  await expect(incoming).toHaveCount(0)
  expect(await item(originalChat, outgoingId)).toMatchObject({
    ok: true,
    result: {
      item: {
        turnScope: { kind: 'thread' },
        body: {
          direction: 'outgoing',
          pingId,
          text: MARKER,
          origin: 'user',
          peer: { handle: OWNER, terminalHandle: primary.pane.handle }
        }
      }
    }
  })
  expect(await item(unrelatedChat, outgoingId)).toMatchObject({ ok: true, result: { item: null } })

  const reply = async (agent: MailPaneAgent, terminalHandle: string) => {
    expect(agent.readLedger().filter((entry) => entry.event === 'start')).toMatchObject([
      { terminalHandle, tty: true }
    ])
    expect(agent.readLedger().filter((entry) => entry.event === 'ping-reply')).toEqual([])
    agent.requestReply(`@${origin.handle}`, pingId)
    const replies = () => agent.readLedger().filter((entry) => entry.event === 'ping-reply')
    await expect.poll(replies, { timeout: 20_000 }).toHaveLength(1)
    return replies()[0]
  }
  const unrelatedReply = await reply(unrelated.agent, unrelated.pane.handle)
  expect(unrelatedReply).toMatchObject({
    code: 3,
    response: { ok: false, error: { code: 'not_found', data: { reason: 'mention_reply_unknown' } } }
  })
  receipt('unrelatedReply', unrelatedReply)
  const historicalReply = await reply(primary.agent, primary.pane.handle)
  expect(historicalReply).toMatchObject({
    code: 0,
    response: { ok: true, result: { delivery: 'shown', hop: 1, to: { sessionId: originalChat } } }
  })
  receipt('historicalReply', historicalReply)
  const {
    result: { pingId: replyId }
  } = z.object({ result: z.object({ pingId: z.string() }) }).parse(historicalReply.response)
  expect(isAgentMentionPingId(replyId)).toBe(true)
  const incomingId = agentJournalItemKey(incomingMentionItemIdentity(replyId))
  expect(await item(originalChat, incomingId)).toMatchObject({
    ok: true,
    result: {
      item: {
        turnScope: { kind: 'thread' },
        body: {
          direction: 'incoming',
          replyTo: pingId,
          text: REPLY,
          origin: 'agent',
          peer: { handle: OWNER, terminalHandle: primary.pane.handle }
        }
      }
    }
  })
  expect(await item(unrelatedChat, incomingId)).toMatchObject({ ok: true, result: { item: null } })
  await expect(incoming).toHaveCount(0)
  await activate(originalChat)
  await expect(incoming).toHaveCount(1)
  await expect(incoming).toContainText(REPLY)
  await expect(outgoing).toHaveCount(2)
  await expect(turns).toHaveCount(1)
  await expect(order.nth(0)).toHaveAttribute('data-mention-direction', 'outgoing')
  await expect(order.nth(1)).toHaveAttribute('aria-label', 'Turn 1')
  await expect(order.nth(2)).toHaveAttribute('data-mention-direction', 'outgoing')
  await expect(order.nth(3)).toHaveAttribute('data-mention-direction', 'incoming')
  await expect(laterPing.getByText(`To @@${OWNER}`, { exact: true })).toBeVisible()
  await expect(incoming.getByText(`Reply from @@${OWNER}`, { exact: true })).toBeVisible()
  expect(await isHidden()).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('terminal-mention-between-turn.png') })

  await send('Finish the next turn after the mention exchange.')
  await expect(order.nth(4)).toHaveAttribute('aria-label', 'Turn 2')
  await expect(turns.nth(1).getByText('Stub reply.', { exact: true })).toBeVisible()
  await expect(turns.nth(1).locator('[data-chat-row="turn-footer"]')).toContainText('Worked for')
  await expect(log.locator('[data-chat-row="turn-footer"]')).toHaveCount(2)
  await expect(log.getByText(/No reply|Working for/)).toHaveCount(0)
  expect(await isHidden()).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('terminal-mention-reply.png') })
  receipt('transcript', {
    viewport: await page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
    orderedRows: await order.evaluateAll((rows) =>
      rows.map(
        (row) => row.getAttribute('aria-label') ?? row.getAttribute('data-mention-direction')
      )
    ),
    footers: await log.locator('[data-chat-row="turn-footer"]').allTextContents()
  })

  // Replace the PTY in place. Closing the tab would retire its layout identity too.
  const replacementAgent = await prepareAgent()
  const { tabId, leafId, ptyId, worktreePath } = primary.pane
  const spawned = await page.evaluate(
    ({ tabId, leafId, ptyId, worktreeId, worktreePath }) =>
      window.api.pty.spawn({
        cols: 80,
        rows: 24,
        cwd: worktreePath,
        worktreeId,
        tabId,
        leafId,
        replacesPtyId: ptyId,
        agentLaunch: {
          launch: {
            agent: 'codex',
            surface: 'terminal',
            target: { kind: 'existing', worktree: `id:${worktreeId}` }
          }
        }
      }),
    { tabId, leafId, ptyId, worktreeId, worktreePath }
  )
  expect(spawned.incarnationId).toEqual(expect.any(String))
  expect(spawned.incarnationId).not.toBe(primary.pane.incarnationId)
  receipt('replacementSpawn', {
    tabId,
    leafId,
    ptyId: spawned.id,
    incarnationId: spawned.incarnationId
  })
  await page.reload()
  await waitForSessionReady(page)
  await activate(tabId)
  replacementAgent.setTitle(CODEX_IDLE_TITLE)
  const replacement = {
    agent: replacementAgent,
    pane: await readyPane(
      replacementAgent,
      { tabId, leafId },
      (row) => row.ptyId === spawned.id && row.incarnationId === spawned.incarnationId
    )
  }
  expect(
    (await handles()).some(
      (row) => row.terminalHandle === primary.pane.handle || row.handle === OWNER
    )
  ).toBe(false)
  expect(replacement.pane.tabId).toBe(primary.pane.tabId)
  expect(replacement.pane.leafId).toBe(primary.pane.leafId)
  expect(replacement.pane.incarnationId).not.toBe(primary.pane.incarnationId)
  const replacementBefore = replacement.agent.readStdin()
  const replacementReply = await reply(replacement.agent, replacement.pane.handle)
  expect(replacementReply).toMatchObject({
    code: 3,
    response: { ok: false, error: { code: 'not_found', data: { reason: 'mention_reply_unknown' } } }
  })
  receipt('wrongGenerationReply', { pane: ownerProof(replacement.pane), reply: replacementReply })
  const staleAlias = await desktop('agentMention.send', {
    fromSessionId: originalChat,
    to: `@${OWNER}`,
    text: 'QRK90_REFUSED_REPLACEMENT'
  })
  receipt('staleAlias', staleAlias)
  expect(staleAlias).toMatchObject({
    ok: false,
    error: { code: 'mention_handle_unknown' }
  })
  expect(primaryBytes()).toBe(acceptedFrame)
  expect(unrelated.agent.readStdin()).toBe(unrelatedBefore)
  expect(replacement.agent.readStdin()).toBe(replacementBefore)
  await activate(originalChat)
  for (const { agent } of [primary, unrelated, replacement]) {
    expect(agent.readLedger().filter((entry) => entry.event === 'ping-reply')).toHaveLength(1)
  }
  await expect(incoming).toHaveCount(1)
  await expect(outgoing).toHaveCount(2)
  await expect(turns).toHaveCount(2)
  expect(await isHidden()).toBe(true)
  receipt('final', {
    submittedFrames: 2,
    additionalReceiverBytes: 0,
    replies: 1,
    providerTurns: 2,
    hidden: true
  })
})
