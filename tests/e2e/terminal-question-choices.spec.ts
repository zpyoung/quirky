import { mkdir, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { test, expect } from './helpers/quirky-app'
import { readHookEndpoint } from './helpers/agent-hook-endpoint'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { waitForActivePaneHookDescriptor, waitForActiveTerminalManager } from './helpers/terminal'

const QUESTION = 'Which boss should follow it in wave 7?'
const CHOICES = [
  'Molten Knight — starts slow and armored, then sheds its armor at half health and sprints for the reactor.',
  'Brood Queen — releases a small swarm at each bend, forcing towers to split their fire.',
  'Pulse Golem — alternates between heavy armor and brief vulnerable windows, rewarding timed bursts.'
]

test('Codex terminal choices are readable buttons in Needs you in both themes', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page, 30_000)
  const { worktreeId } = await waitForActivePaneHookDescriptor(page)
  const pane = { paneKey: `terminal-question-proof:${randomUUID()}`, worktreeId }
  const endpoint = await readHookEndpoint(electronApp)
  const post = async (payload: Record<string, unknown>) => {
    const response = await fetch(`http://127.0.0.1:${endpoint.port}/hook/codex`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quirky-Agent-Hook-Token': endpoint.token },
      body: JSON.stringify({
        ...pane,
        tabId: pane.paneKey.split(':')[0],
        env: endpoint.env,
        version: endpoint.version,
        payload: { session_id: 'terminal-choice-e2e', turn_id: 'boss-turn', ...payload }
      })
    })
    expect(response.status).toBe(204)
  }
  await post({
    hook_event_name: 'UserPromptSubmit',
    prompt: 'Give me three boss ideas and let me choose.'
  })
  await post({
    hook_event_name: 'PreToolUse',
    tool_name: 'request_user_input_async',
    tool_use_id: 'boss-call',
    tool_input: { questions: [{ title: QUESTION, options: CHOICES }] }
  })
  await page.evaluate(() => {
    window.__store?.getState().setRightSidebarTab('needs-you')
    window.__store?.getState().setRightSidebarOpen(true)
  })
  const row = page
    .getByTestId('needs-you-panel')
    .locator('[data-needs-you-row]')
    .filter({ hasText: QUESTION })
  const cdp = await page.context().newCDPSession(page)
  try {
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate(
        (next) => window.__store?.getState().updateSettings({ theme: next }),
        theme
      )
      const root = expect(page.locator('html'))
      const darkClass = /(^|\s)dark(\s|$)/
      await (theme === 'dark' ? root.toHaveClass(darkClass) : root.not.toHaveClass(darkClass))
      for (const choice of CHOICES) {
        const button = row.getByRole('button', { name: choice, exact: true })
        await expect(button).toBeVisible()
        await expect(button).toBeEnabled()
        expect(
          await button.evaluate((node) => {
            const parent = node.closest('[data-needs-you-row]')?.getBoundingClientRect()
            const bounds = node.getBoundingClientRect()
            return !!parent && bounds.left >= parent.left && bounds.right <= parent.right
          })
        ).toBe(true)
      }
      const directory = testInfo.outputPath('appearance-screenshots')
      await mkdir(directory, { recursive: true })
      await cdp.send('Page.captureScreenshot', { format: 'png' })
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      await writeFile(
        join(directory, `terminal-question-choices-${theme}.png`),
        Buffer.from(data, 'base64')
      )
    }
  } finally {
    await cdp.detach()
    await post({ hook_event_name: 'Stop', last_assistant_message: 'Question ended.' })
  }
})
