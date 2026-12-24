import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { waitForSessionReady } from './helpers/store'
import { test } from './helpers/structured-claude-stub'

const REPORT =
  "Your week page now shows saved opened-to-merged times right away and refreshes them behind, with About the same for small differences: reload http://localhost:5173/?week=2026-12-21.[[relayed:itm_01MAJY40SXSDAB7WMFK37YGQPE]] It's merged, your digest is restarted and the database was backed up first.\n\nI've asked the Claude at `term_caf3d88f` to update your running Roundtable with the quiet time, keeping your chats and notes. It will open a chat to check it shows, and I'll tell you what it reports."

test('avatar reports keep the week link clean and omit internal terminal locators', async ({
  quirkyPage: page,
  claudeStub
}, testInfo) => {
  await writeFile(
    path.join(path.dirname(claudeStub.launchLog), 'avatar-refresh.json'),
    JSON.stringify({
      question: 'unused refresh trigger',
      answer: '',
      refreshReply: '',
      otherReply: REPORT
    })
  )
  const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`
  await writeFile(
    claudeStub.command,
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(path.join(process.cwd(), 'tests/e2e/fixtures/avatar-refresh-claude-stub.cjs'))} ${quote(claudeStub.launchLog)} "$@"\n`
  )
  await waitForSessionReady(page)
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
  }, buildFakeAgentCommandOverride(claudeStub.command))
  const pane = page.getByTestId('avatar-pane')
  const composer = pane.getByRole('textbox', { name: 'Message', exact: true })
  await expect(composer).toBeEnabled({ timeout: 60_000 })
  await expect(pane.getByText('Ready to watch your jobs.', { exact: true })).toBeVisible({
    timeout: 30_000
  })
  await composer.fill('Tell me what is ready')
  await composer.press('Enter')
  const link = pane.getByRole('link', {
    name: 'http://localhost:5173/?week=2026-12-21',
    exact: true
  })
  await expect(link).toBeVisible({ timeout: 30_000 })
  await expect(link).toHaveAttribute('href', 'http://localhost:5173/?week=2026-12-21')
  await expect(
    pane.getByText("I've asked the Claude to update your running Roundtable", { exact: false })
  ).toBeVisible()
  await expect(pane.getByText('[[relayed:', { exact: false })).toHaveCount(0)
  await expect(pane.locator('code').filter({ hasText: 'term_caf3d88f' })).toHaveCount(0)
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(
      (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
      theme
    )
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
    await link.scrollIntoViewIfNeeded()
    const cdp = await page.context().newCDPSession(page)
    try {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const name = `avatar-report-codes-${theme}`
      const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
      await mkdir(path.dirname(screenshot), { recursive: true })
      await writeFile(screenshot, Buffer.from(data, 'base64'))
      await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
    } finally {
      await cdp.detach()
    }
  }
})
