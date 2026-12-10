import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatView } from './helpers/native-chat-view'
import { createChatOnHost, test } from './helpers/structured-claude-stub'

test('lists the host’s enabled MCP servers before the first chat message', async ({
  quirkyPage: page,
  claudeStub
}) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const added = await page.evaluate(async (command) => {
    await window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } })
    return window.api.runtime.call({
      method: 'mcpServers.add',
      params: {
        config: { name: 'host-smoke', command: '/usr/bin/true', args: [], env: [] }
      }
    })
  }, buildFakeAgentCommandOverride(claudeStub.command))
  expect(added, JSON.stringify(added)).toMatchObject({ ok: true })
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
  await chatView(page).getByRole('button', { name: 'MCP Servers', exact: true }).click()
  const list = page.getByRole('dialog', { name: 'MCP Servers' })
  await expect(list.getByText('host-smoke', { exact: true })).toBeVisible()
})
