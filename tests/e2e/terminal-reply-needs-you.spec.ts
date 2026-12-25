import { test, expect } from './helpers/quirky-app'
import { emitCodexHookStatus, readHookEndpoint } from './helpers/agent-hook-endpoint'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import {
  sendToTerminal,
  waitForActivePaneHookDescriptor,
  waitForActivePanePtyId,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from './helpers/terminal'

// the Codex turn from round 14 that ended on a go-ahead question Needs you could only link to
const GO_AHEAD =
  '1. Add a Rename action directly in the saved formations list, with Save and Cancel controls.\n2. Update only the name and test that it persists after reload with every other detail unchanged.\n\n**Do I have your go-ahead to build WRK-23?**'

test('Needs you offers a Reply box for a Codex question that ended its turn', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page, 30_000)
  // no agent can report from a pane before its shell runs, and a status posted that early is lost
  const ptyId = await waitForActivePanePtyId(page)
  await sendToTerminal(page, ptyId, "printf '__TERMINAL_REPLY_READY_%s__\\n' ok\r")
  await waitForTerminalOutput(page, '__TERMINAL_REPLY_READY_ok__')
  const descriptor = await waitForActivePaneHookDescriptor(page)
  const endpoint = await readHookEndpoint(electronApp)
  await emitCodexHookStatus(endpoint, {
    ...descriptor,
    sessionId: 'wrk-23',
    state: 'working',
    prompt: 'Plan WRK-23: let me rename a saved formation'
  })
  await emitCodexHookStatus(endpoint, {
    ...descriptor,
    sessionId: 'wrk-23',
    state: 'done',
    lastAssistantMessage: GO_AHEAD
  })

  await page.locator('[data-rail-tool="needs-you"]').click()
  const row = page
    .getByTestId('needs-you-panel')
    .locator('[data-needs-you-row]')
    .filter({ hasText: 'go-ahead to build WRK-23' })
  await expect(row).toBeVisible({ timeout: 20_000 })
  await expect(row.getByRole('button', { name: 'Reply…' })).toBeVisible()
  await expect(row.getByRole('button', { name: /Go to terminal/ })).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/terminal-reply-collapsed.png')
  })

  await row.getByRole('button', { name: 'Reply…' }).click()
  const reply = row.getByRole('textbox', { name: 'Add a note' })
  await expect(reply).toBeVisible()
  await reply.fill('Yes, go ahead and build WRK-23.')
  await expect(row.getByRole('button', { name: 'Send answer' })).toBeEnabled()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/terminal-reply-expanded.png')
  })
})
