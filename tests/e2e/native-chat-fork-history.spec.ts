import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { z } from 'zod'
import type {} from '../../src/renderer/src/env'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../src/shared/structured-agent-session-mutation'
import { buildShellCommandFromArgv } from '../../src/shared/tui-agent-startup-shell'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, SUPPORTED, test as base } from './helpers/structured-claude-stub'

const test = base.extend<{ ompStub: { command: string; ledger: string } }>({
  ompStub: async ({ claudeStub }, provideFixture) => {
    const dir = dirname(claudeStub.command)
    const command = join(dir, 'omp')
    const ledger = join(dir, 'omp-forks.jsonl')
    const script = join(process.cwd(), 'tests/e2e/fixtures/structured-omp-fork-stub.cjs')
    const argv = buildShellCommandFromArgv([process.execPath, script, ledger], 'posix')
    await writeFile(command, `#!/bin/sh\nexec ${argv} "$@"\n`, { mode: 0o700 })
    await provideFixture({ command, ledger })
  },
  launchEnv: async ({ launchEnv, ompStub }, provideFixture) => {
    await provideFixture({
      ...launchEnv,
      OMP_CODING_AGENT_DIR: join(dirname(ompStub.command), '.omp', 'agent')
    })
  }
})

test.skip(!SUPPORTED, 'fixture wrappers require a POSIX shell')

function visibleChat(page: Page): Locator {
  return chatView(page).filter({ visible: true })
}

function chatTabs(page: Page, worktreeId: string) {
  return page.evaluate(
    (id) =>
      (window.__store?.getState().unifiedTabsByWorktree[id] ?? [])
        .filter((tab) => tab.contentType === 'agent-session')
        .map(({ id, entityId }) => ({ id, entityId })),
    worktreeId
  )
}

async function tabFor(page: Page, worktreeId: string, sessionId: string): Promise<Locator> {
  const find = async () =>
    (await chatTabs(page, worktreeId)).find((tab) => tab.entityId === sessionId)?.id
  await expect.poll(find).toBeTruthy()
  return page.locator(`[data-testid="sortable-tab"][data-tab-id="${await find()}"]`)
}

async function send(chat: Locator, text: string): Promise<void> {
  await chatComposer(chat).fill(text)
  await chatSendButton(chat).click()
  await expect(chat.getByText(`Reply to ${text}`, { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)
}

async function nameSourceCopy(page: Page, sessionId: string, title: string): Promise<string> {
  const history = await page.evaluate(
    (id) =>
      window.api.runtime.call({
        method: 'agentSession.history',
        params: { sessionId: id, direction: 'tail' }
      }),
    sessionId
  )
  const {
    result: {
      page: { fence }
    }
  } = z
    .object({
      result: z.object({ page: z.object({ fence: z.number() }) })
    })
    .parse(history)
  const fields = { title }
  const fork = await page.evaluate(
    (params) =>
      window.api.runtime.call({
        method: 'agentSession.fork',
        params
      }),
    {
      ...fields,
      envelope: {
        sessionId,
        expectedRuntimeFence: fence,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.fork',
          sessionId,
          fields
        })
      }
    }
  )
  return z.object({ result: z.object({ ok: z.literal(true), sessionId: z.string() }) }).parse(fork)
    .result.sessionId
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath('appearance-screenshots', `${name}.png`)
  await mkdir(dirname(path), { recursive: true })
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(path, Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach()
  }
}

async function assertOrder(
  chat: Locator,
  prompts: readonly string[],
  divider: string
): Promise<void> {
  const log = chat.getByRole('log', { name: 'Chat', exact: true })
  const rows = log.locator(':scope > [data-turn-key], :scope > [data-chat-row="fork"]')
  const turns = log.locator('[data-turn-key]')
  await expect(turns).toHaveCount(prompts.length)
  for (const [index, prompt] of prompts.entries()) {
    const turn = turns.nth(index)
    await expect(turn).toHaveAttribute('aria-label', `Turn ${index + 1}`)
    await expect(turn.getByText(prompt, { exact: true })).toHaveCount(1)
    await expect(turn.getByText(`Reply to ${prompt}`, { exact: true })).toHaveCount(1)
  }
  await expect(rows.nth(2)).toHaveText(divider)
  const marker = log.locator('[data-chat-row="fork"]')
  await expect(marker).toHaveCount(1)
  await expect(marker.getByRole('button')).toHaveCount(0)
  await expect(marker.locator('[data-turn-key], [data-chat-row]')).toHaveCount(0)
  await expect(log.getByText('No reply', { exact: true })).toHaveCount(0)
  await expect(log.getByText(/session_title_changed|Unadmitted (Claude|OMP) title/u)).toHaveCount(0)
}

for (const agent of ['claude', 'omp'] as const) {
  test(`${agent} header fork copies only its source and puts the divider between turns`, async ({
    quirkyPage: page,
    claudeStub,
    ompStub
  }, testInfo) => {
    test.setTimeout(90_000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    await page.evaluate(
      (overrides) =>
        window.__store?.getState().updateSettings({
          nativeChatAutoName: false,
          agentCmdOverrides: overrides
        }),
      {
        claude: buildFakeAgentCommandOverride(claudeStub.command),
        omp: buildFakeAgentCommandOverride(ompStub.command)
      }
    )
    const source = await createChatOnHost(page, worktreeId, agent)
    const sibling = await createChatOnHost(page, worktreeId, agent)
    const siblingTitle = `Fork fixture ${agent} sibling only`
    const first = `Fork fixture ${agent} first`
    const second = `Fork fixture ${agent} second`
    const next = `Fork fixture ${agent} new turn`
    const chat = visibleChat(page)
    const siblingTab = await tabFor(page, worktreeId, sibling)
    await siblingTab.click()
    await send(chat, siblingTitle)
    await (await tabFor(page, worktreeId, source)).click()
    await send(chat, first)
    await send(chat, second)
    const admittedTitle = 'Admitted fixture title'
    const namedSource =
      agent === 'claude' ? await nameSourceCopy(page, source, admittedTitle) : source
    const sourceTab = await tabFor(page, worktreeId, namedSource)
    await sourceTab.click()
    if (agent === 'claude') {
      await expect(chat.locator('header h2')).toHaveText(admittedTitle)
    }
    const before = new Set((await chatTabs(page, worktreeId)).map(({ entityId }) => entityId))
    const fork = chat.getByRole('button', { name: 'Fork', exact: true })
    await expect(fork).toBeEnabled()
    await fork.click()
    const newTab = async () =>
      (await chatTabs(page, worktreeId)).find(({ entityId }) => !before.has(entityId))
    await expect.poll(newTab, { timeout: 30_000 }).toBeTruthy()
    const childTab = page.locator(
      `[data-testid="sortable-tab"][data-tab-id="${(await newTab())?.id}"]`
    )
    const divider = agent === 'claude' ? `Forked from ${admittedTitle}` : 'Forked from another chat'
    await assertOrder(chat, [first, second], divider)
    const title = agent === 'claude' ? `${admittedTitle} (fork)` : 'OMP Chat'
    await expect(chat.locator('header h2')).toHaveText(title)
    if (agent === 'claude') {
      await expect(childTab).toContainText(title)
    } else {
      const ledger = (await readFile(ompStub.ledger, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      expect(ledger).toEqual([
        {
          source: expect.any(String),
          target: expect.any(String),
          messages: [first, `Reply to ${first}`, second, `Reply to ${second}`]
        }
      ])
      expect(ledger[0]?.source).not.toBe(ledger[0]?.target)
    }
    await capture(page, testInfo, `fork-${agent}-history`)
    await expect(chat.getByText(siblingTitle, { exact: true })).toHaveCount(0)
    await send(chat, next)
    await assertOrder(chat, [first, second, next], divider)
    await expect(chat.getByRole('log').locator(':scope > *').last()).toHaveAttribute(
      'aria-label',
      'Turn 3'
    )
    await siblingTab.click()
    await expect(chat.getByText(siblingTitle, { exact: true })).toBeVisible()
    await expect(chat.getByText(first, { exact: true })).toHaveCount(0)
    await expect(chat.getByText(next, { exact: true })).toHaveCount(0)
    await expect(chat.locator('[data-chat-row="fork"]')).toHaveCount(0)
    await sourceTab.click()
    await expect(chat.getByText(first, { exact: true })).toBeVisible()
    await expect(chat.getByText(next, { exact: true })).toHaveCount(0)
    await expect(chat.getByText(siblingTitle, { exact: true })).toHaveCount(0)
    await childTab.click()
    await assertOrder(chat, [first, second, next], divider)
  })
}
