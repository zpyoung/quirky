import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { AvatarDatabase } from '../../src/main/avatar/avatar-database'
import { createAvatarStores } from '../../src/main/avatar/avatar-stores'
import { getQuirkyProfileDirectory } from '../../src/main/quirky-profiles/profile-storage-paths'
import { TERMINAL_HOST_CAP_HINT } from '../../src/shared/terminal-spawn-error-copy'
import { expect } from './helpers/quirky-app'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { waitForSessionReady } from './helpers/store'
import { test } from './helpers/structured-claude-stub'

// the launch the user approved in round 24, refused at the Mac's terminal limit
const SHOPSCOUT_WORKTREE =
  '4d49ca4f-daa7-4c0b-bf17-453fa6bc7f6d::/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-shopscout/wrk6-27-never-show-again'

test("a launch refused at the terminal limit says it didn't happen, and why", async ({
  quirkyPage: page,
  electronApp,
  claudeStub
}, testInfo) => {
  await writeFile(
    path.join(path.dirname(claudeStub.launchLog), 'avatar-refresh.json'),
    JSON.stringify({ question: 'unused', answer: '', refreshReply: '', otherReply: '' })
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
  // the chat leaves out log rows older than its first turn, so append once that turn is shown
  await expect(pane.getByText('Ready to watch your jobs.', { exact: true })).toBeVisible({
    timeout: 60_000
  })
  const directory = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const profileId = await page.evaluate(
    async () => (await window.api.quirkyProfiles.list()).activeProfileId
  )
  const database = new AvatarDatabase(getQuirkyProfileDirectory(profileId, directory))
  try {
    createAvatarStores(database).log.append({
      kind: 'action',
      target: { kind: 'worktree', id: SHOPSCOUT_WORKTREE, hostId: 'local', repoId: null },
      body: {
        verb: 'agent.launch',
        method: 'agent.launch',
        host: 'local',
        failed: 'runtime_error',
        reason: TERMINAL_HOST_CAP_HINT
      }
    })
  } finally {
    database.close()
  }
  const row = pane.locator('[data-chat-row="avatar-action"][data-failed="true"]')
  await expect(row).toHaveCount(1, { timeout: 60_000 })
  await expect(row).toContainText(
    `Couldn't start an agent · wrk6-27-never-show-again · ${TERMINAL_HOST_CAP_HINT}`
  )
  await expect(row).not.toContainText('Started an agent')
  await expect(row).not.toContainText('runtime_error')
  await expect(row).not.toContainText('4d49ca4f')
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(
      (theme) => window.__store?.getState().updateSettingsOrThrow({ theme }),
      theme
    )
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`))
    await row.scrollIntoViewIfNeeded()
    const cdp = await page.context().newCDPSession(page)
    try {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const name = `avatar-failed-action-reason-${theme}`
      const screenshot = testInfo.outputPath('appearance-screenshots', `${name}.png`)
      await mkdir(path.dirname(screenshot), { recursive: true })
      await writeFile(screenshot, Buffer.from(data, 'base64'))
      await testInfo.attach(name, { path: screenshot, contentType: 'image/png' })
    } finally {
      await cdp.detach()
    }
  }
})
