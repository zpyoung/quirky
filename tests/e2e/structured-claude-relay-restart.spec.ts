import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { buildShellCommandFromArgv } from '../../src/shared/tui-agent-startup-shell'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'
import { expect, test } from './helpers/quirky-app'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/quirky-restart'
import { waitForSessionReady } from './helpers/store'
import { createChatOnHost } from './helpers/structured-claude-stub'

async function activateChat(page: Page, worktreeId: string, sessionId: string): Promise<void> {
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
}

test('the same Claude turn writes while Quirky is closed and finishes after restart', async (// oxlint-disable-next-line no-empty-pattern -- This restart test owns both app launches.
{}, testInfo) => {
  test.setTimeout(150_000)
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  const restart = createRestartSession(testInfo)
  const dir = join(restart.userDataDir, 'claude-stub')
  const eventsPath = join(dir, 'provider-events.log')
  const readEvents = () => (existsSync(eventsPath) ? readFileSync(eventsPath, 'utf8') : '')
  const diagnostics: string[] = []
  const onStderr = (chunk: string): void => {
    if (chunk.includes('[agent-session]')) {
      diagnostics.push(chunk.slice(0, 4096))
      if (diagnostics.length > 8) {
        diagnostics.shift()
      }
    }
  }
  let app: ElectronApplication | undefined
  try {
    mkdirSync(dir)
    const command = join(dir, 'claude')
    const stub = join(process.cwd(), 'tests/e2e/fixtures/structured-claude-stub.cjs')
    const wrapper = buildShellCommandFromArgv([
      process.execPath,
      stub,
      join(dir, 'launches.jsonl'),
      '--stub-paused-turn'
    ])
    writeFileSync(command, `#!/bin/sh\nexec ${wrapper} "$@"\n`, { mode: 0o700 })

    const first = await restart.launch({ onStderr })
    app = first.app
    const worktreeId = await attachRepoAndOpenTerminal(first.page, repoPath)
    await waitForSessionReady(first.page)
    await first.page.evaluate(async (claude) => {
      await window.__store?.getState().updateSettings({ agentCmdOverrides: { claude } })
    }, buildFakeAgentCommandOverride(command))
    const sessionId = await createChatOnHost(first.page, worktreeId)
    await activateChat(first.page, worktreeId, sessionId)
    const chat = chatView(first.page)
    await chatComposer(chat).click()
    await first.page.keyboard.type('Continue this Claude turn across the restart')
    await chatSendButton(chat).click()
    await expect(chat.getByTitle('Stop (Esc)', { exact: true })).toBeVisible({ timeout: 30_000 })

    const startedPattern = /^initialize ([1-9]\d*)\nturn-start \1\n$/
    await expect.poll(readEvents, { timeout: 30_000 }).toMatch(startedPattern)
    const started = readEvents()
    const pid = startedPattern.exec(started)?.[1]
    if (!pid) {
      throw new Error(`Unexpected Claude provider events: ${started}`)
    }

    const firstProcess = first.app.process()
    await restart.close(first.app)
    app = undefined
    expect(firstProcess.exitCode ?? firstProcess.signalCode).not.toBeNull()
    writeFileSync(join(dir, 'continue'), 'continue')
    const continued = `${started}offline-output ${pid}\n`
    await expect.poll(readEvents, { timeout: 10_000 }).toBe(continued)

    const second = await restart.launch({ onStderr })
    app = second.app
    await waitForSessionReady(second.page)
    await activateChat(second.page, worktreeId, sessionId)
    const reopened = chatView(second.page)
    const answer = reopened.getByText('Claude wrote this while Quirky was closed.', { exact: true })
    await expect(answer).toHaveCount(1, { timeout: 30_000 })
    await expect(answer).toBeVisible()
    const stop = reopened.getByTitle('Stop (Esc)', { exact: true })
    await expect(stop).toBeVisible()

    writeFileSync(join(dir, 'finish'), 'finish')
    await expect(stop).toHaveCount(0, { timeout: 30_000 })
    await expect(answer).toHaveCount(1)
    await expect.poll(readEvents).toBe(`${continued}result ${pid}\n`)
  } catch (error) {
    if (diagnostics.length > 0) {
      await testInfo.attach('chat host diagnostics', {
        body: diagnostics.join('\n'),
        contentType: 'text/plain'
      })
    }
    throw error
  } finally {
    await restart.dispose(app)
  }
})
