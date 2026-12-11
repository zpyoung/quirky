import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

const RECEIVER = 'title-receiver'
const FIRST_PING = 'Check the fixture spool.'
const FIRST_USER = 'Repair the invoice rounding.'
const GENERATED = 'Invoice rounding repair'
const MANUAL = 'My invoice notes'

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

test('an incoming ping runs without naming the chat; the first composer turn names it once', async ({
  quirkyPage: page,
  electronApp,
  claudeStub
}, testInfo) => {
  test.setTimeout(90_000)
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
  const generator = join(profile, 'inert-chat-title.cjs')
  const ledger = join(profile, 'inert-chat-title-inputs.jsonl')
  writeFileSync(
    generator,
    `const { appendFileSync, readFileSync } = require('node:fs')
const input = readFileSync(0, 'utf8').trim()
appendFileSync(${JSON.stringify(ledger)}, JSON.stringify(input) + '\\n')
console.log(input === ${JSON.stringify(FIRST_USER)} ? ${JSON.stringify(GENERATED)} : 'Unexpected title source')
`
  )
  await page.evaluate(
    async ({ claude, command }) => {
      const state = window.__store?.getState()
      if (!state) {
        throw new Error('Renderer store not available')
      }
      await state.updateSettings({
        agentCmdOverrides: { claude },
        nativeChatAutoName: true,
        sourceControlAi: {
          enabled: true,
          agentId: 'custom',
          selectedModelByAgent: {},
          selectedThinkingByModel: {},
          instructionsByOperation: {},
          customAgentCommand: command,
          actions: {
            conversationName: { agentId: 'custom', commandInputTemplate: '{firstPrompt}' }
          }
        }
      })
    },
    {
      claude: buildFakeAgentCommandOverride(claudeStub.command),
      command: `${JSON.stringify(process.execPath)} ${JSON.stringify(generator)}`
    }
  )
  const call = (method: string, params: object) =>
    page.evaluate((request) => window.api.runtime.call(request), { method, params })
  const sender = await createChatOnHost(page, worktreeId)
  const receiver = await createChatOnHost(page, worktreeId)
  expect(
    await call('agentMention.rename', { sessionId: receiver, handle: RECEIVER })
  ).toMatchObject({
    ok: true,
    result: { target: { sessionId: receiver, handle: RECEIVER } }
  })
  const tabId = await page.waitForFunction(
    ({ worktreeId, receiver }) =>
      window.__store
        ?.getState()
        .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === receiver)?.id,
    { worktreeId, receiver }
  )
  const tab = page
    .getByTestId('sortable-tab')
    .and(page.locator(`[data-tab-id="${await tabId.jsonValue()}"]`))
  await tab.click()
  await expect(tab).toHaveAttribute('data-active', 'true')
  await expect(tab).toHaveAttribute('data-tab-title', 'Chat')
  const chat = chatView(page).filter({ visible: true })
  const composer = chatComposer(chat)
  const waitForReply = async (number: number, prompt: string) => {
    const row = chat.locator(`[data-turn-key][aria-label="Turn ${number}"]`)
    await expect(row.getByText(prompt, { exact: true })).toBeVisible()
    await expect(row.getByText('Stub reply.', { exact: true })).toBeVisible()
    await expect(row.locator('[data-chat-row="turn-footer"]')).toContainText('Worked for')
    await expect(chat).toHaveAttribute('data-native-chat-working', 'false')
  }
  const ping = async (text: string) => {
    const response = await call('agentMention.send', { fromSessionId: sender, to: RECEIVER, text })
    expect(response).toMatchObject({
      ok: true,
      result: { origin: 'user', to: { sessionId: receiver, handle: RECEIVER } }
    })
  }
  const send = async (text: string) => {
    await composer.click()
    await page.keyboard.insertText(text)
    await composer.press('Enter')
  }
  const targetName = async (name: string | null) => {
    await expect
      .poll(() => call('agentMention.list', { workspaceId: worktreeId }))
      .toMatchObject({
        ok: true,
        result: {
          agents: expect.arrayContaining([expect.objectContaining({ sessionId: receiver, name })])
        }
      })
  }
  const titleInputs = () =>
    existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n') : []

  await ping(FIRST_PING)
  await waitForReply(1, FIRST_PING)
  await expect(tab.getByText('Chat', { exact: true })).toBeVisible()
  await targetName(null)
  expect(titleInputs()).toEqual([])
  expect(await isHidden()).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('first-ping-untitled.png') })

  await send(FIRST_USER)
  await waitForReply(2, FIRST_USER)
  await expect(tab.getByText(GENERATED, { exact: true })).toBeVisible()
  await targetName(GENERATED)
  expect(titleInputs()).toEqual([JSON.stringify(FIRST_USER)])
  expect(await isHidden()).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('first-user-named.png') })

  await send('Keep the current title.')
  await waitForReply(3, 'Keep the current title.')
  await expect(tab).toHaveAttribute('data-tab-title', GENERATED)
  await tab.dblclick()
  const rename = tab.locator('[data-tab-rename-input="true"]')
  await rename.fill(MANUAL)
  await rename.press('Enter')
  await ping('A later ping changes no title.')
  await waitForReply(4, 'A later ping changes no title.')
  await expect(tab.getByText(MANUAL, { exact: true })).toBeVisible()
  expect(titleInputs()).toEqual([JSON.stringify(FIRST_USER)])
  expect(await isHidden()).toBe(true)
  writeFileSync(
    testInfo.outputPath('first-ping-title-receipt.json'),
    JSON.stringify(
      {
        receiver,
        titleAfterPingOnly: 'Chat',
        hostConversationNameAfterPingOnly: null,
        titleAfterFirstUser: GENERATED,
        titleAfterManualRenameAndPing: await tab.getAttribute('data-tab-title'),
        generatorInputJson: titleInputs(),
        windowsStayedHidden: true
      },
      null,
      2
    )
  )
})
