import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { needsYouItemSchema } from '../../src/shared/rpc-contract/needs-you-params'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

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
    state.setRightSidebarTab('avatar')
    state.setRightSidebarOpen(true)
  }, command)
  const pane = page.getByTestId('avatar-pane')
  const composer = pane.getByRole('textbox', { name: 'Message', exact: true })
  await expect(pane.getByText('Ready to watch your jobs.', { exact: true })).toBeVisible({
    timeout: 60_000
  })
  await composer.fill('Where are my Pando notes?')
  await composer.press('Enter')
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
  await expect.poll(readTabId, { timeout: 30_000 }).toBeTruthy()
  await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTabId()}"]`).click()
  const chat = chatView(page).filter({
    has: page.locator('[aria-placeholder^="Message Claude"]')
  })
  for (let index = 0; index < 4; index += 1) {
    await chatComposer(chat).fill('Ask before running the preflight')
    await chatComposer(chat).press('Enter')
    let itemId: string | undefined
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
    expect(reply).toMatchObject({ ok: true })
    await expect(chat.getByText('Preflight approved.', { exact: true })).toHaveCount(index + 1, {
      timeout: 30_000
    })
    await expect(pane.getByText(NEWS, { exact: true })).toBeVisible()
  }
  await expect
    .poll(() => readFile(`${claudeStub.launchLog}.avatar-turns`, 'utf8'))
    .toBe(turnsBefore)
  await expect(pane.getByText(/Noted: you|<inbox-batch/)).toHaveCount(0)
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(
      (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
      theme
    )
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
    const cdp = await page.context().newCDPSession(page)
    try {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const name = `avatar-agent-answers-quiet-${theme}`
      const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
      await mkdir(path.dirname(screenshot), { recursive: true })
      await writeFile(screenshot, Buffer.from(data, 'base64'))
      await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
    } finally {
      await cdp.detach()
    }
  }
})
