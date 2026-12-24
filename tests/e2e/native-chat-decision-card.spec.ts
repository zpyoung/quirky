import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatStopButton, chatView } from './helpers/native-chat-view'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

type CliRun = { code: number; stdout: string; stderr: string }

test('a revised decision card stays one readable row while the next draft is typed', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  test.setTimeout(180_000)
  const stubDir = dirname(claudeStub.launchLog)
  await writeFile(join(stubDir, 'visual-cli'), resolve('out/cli/index.js'))
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  await page.evaluate(async (command) => {
    await window.__store?.getState().updateSettings({
      defaultTuiAgent: 'claude',
      agentCmdOverrides: { claude: command }
    })
  }, buildFakeAgentCommandOverride(claudeStub.command))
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
  const chat = chatView(page)
  await chatComposer(chat).click()
  await page.keyboard.type('Publish a decision card')
  await chatSendButton(chat).click()

  const card = chat.locator('[data-view-card]')
  await expect(card.getByRole('heading', { name: 'First plan' })).toBeVisible({ timeout: 60_000 })
  const viewId = await card.getAttribute('data-view-card')
  const composer = chat.locator('.cm-content[role="textbox"]')
  await composer.click()
  await page.keyboard.type('Keep this draft')

  await writeFile(join(stubDir, 'revise-decision-card'), '')
  await expect(chat.getByText('The decision card is ready.')).toBeVisible({ timeout: 90_000 })
  await expect(chatStopButton(chat)).toHaveCount(0)

  await expect(card).toHaveCount(1)
  await expect(card).toHaveAttribute('data-view-card', viewId ?? '')
  await expect(card.getByRole('heading', { name: 'Latest plan' })).toBeVisible()
  await expect(card.getByText('Ship the release now, or wait a day?')).toBeVisible()
  await expect(card.getByText('Ship now / Wait a day')).toBeVisible()
  await expect(card.getByText('Answer in a message.')).toBeVisible()
  await expect(card.getByRole('button')).toHaveCount(0)
  await expect(composer).toHaveText('Keep this draft')
  await testInfo.attach('decision-card', {
    body: await page.screenshot(),
    contentType: 'image/png'
  })

  const runs = (await readFile(`${claudeStub.launchLog}.visual`, 'utf8'))
    .trim()
    .split('\n')
    .map((line): CliRun => JSON.parse(line))
  expect(runs.map((run) => run.code === 0)).toEqual([true, true, false, true])
  expect(runs[2]?.stdout).toContain('stale-version')
  expect(JSON.parse(runs[3]?.stdout ?? 'null').result).toMatchObject({
    viewId,
    version: 1,
    replayed: true
  })
})
