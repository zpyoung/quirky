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

test('the same ACP prompt streams across a restart, accepts approval, and finishes', async (// oxlint-disable-next-line no-empty-pattern -- This restart test owns both app launches.
{}, testInfo) => {
  test.setTimeout(150_000)
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  const restart = createRestartSession(testInfo)
  const dir = join(restart.userDataDir, 'grok-stub')
  const eventsPath = join(dir, 'provider-events.log')
  const readEvents = () => (existsSync(eventsPath) ? readFileSync(eventsPath, 'utf8') : '')
  const release = (gate: string): void => writeFileSync(join(dir, gate), 'continue')
  const diagnostics: string[] = []
  const onStderr = (chunk: string): void => {
    for (const line of chunk.split('\n')) {
      if (line.includes('[agent-session]')) {
        diagnostics.push(line.slice(0, 4096))
        if (diagnostics.length > 8) {
          diagnostics.shift()
        }
      }
    }
  }
  const firstMessage = 'Continue this Grok turn across the restart'
  const nextMessage = 'Answer this fresh Grok message'
  const prefix = 'Grok started before restart.'
  let app: ElectronApplication | undefined
  let readHistory: (() => Promise<unknown>) | undefined
  try {
    mkdirSync(dir)
    const command = join(dir, 'grok')
    const stub = join(process.cwd(), 'tests/e2e/fixtures/structured-acp-relay-stub.cjs')
    const wrapper = buildShellCommandFromArgv([process.execPath, stub, dir], 'posix')
    writeFileSync(command, `#!/bin/sh\nexec ${wrapper} "$@"\n`, { mode: 0o700 })

    const first = await restart.launch({ onStderr })
    app = first.app
    const worktreeId = await attachRepoAndOpenTerminal(first.page, repoPath)
    await waitForSessionReady(first.page)
    await first.page.evaluate(async (grok) => {
      await window.__store?.getState().updateSettings({ agentCmdOverrides: { grok } })
    }, buildFakeAgentCommandOverride(command))
    const sessionId = await createChatOnHost(first.page, worktreeId, 'grok', {
      permissionMode: 'ask'
    })
    await activateChat(first.page, worktreeId, sessionId)
    const chat = chatView(first.page)
    await chatComposer(chat).click()
    await first.page.keyboard.type(firstMessage)
    await chatSendButton(chat).click()
    await expect(chat.getByTitle('Stop (Esc)', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(chat.getByText(prefix, { exact: true })).toBeVisible({ timeout: 30_000 })

    const started = readEvents()
    const pid = /^([1-9]\d*) initialize\n/.exec(started)?.[1]
    if (!pid) {
      throw new Error(`Unexpected Grok provider events: ${started}`)
    }
    const trace = (...events: string[]) => events.map((event) => `${pid} ${event}\n`).join('')
    const providerSession = 'relay-grok-session'
    const prompt = (text: string) => `session/prompt ${providerSession} ${JSON.stringify(text)}`
    expect(started).toBe(
      trace('initialize', `session/new ${providerSession}`, prompt(firstMessage))
    )

    const firstProcess = first.app.process()
    await restart.close(first.app)
    app = undefined
    expect(firstProcess.exitCode ?? firstProcess.signalCode).not.toBeNull()
    release('continue')
    const continued = started + trace('offline-update', 'offline-permission')
    await expect.poll(readEvents, { timeout: 10_000 }).toBe(continued)

    const second = await restart.launch({ onStderr })
    app = second.app
    await waitForSessionReady(second.page)
    await activateChat(second.page, worktreeId, sessionId)
    readHistory = () =>
      second.page.evaluate(
        (id) =>
          window.api.runtime.call({
            method: 'agentSession.history',
            params: { sessionId: id, direction: 'tail' }
          }),
        sessionId
      )
    const reopened = chatView(second.page)
    const answer = reopened.getByText(`${prefix} Grok kept writing while closed.`, { exact: true })
    await expect(answer).toHaveCount(1, { timeout: 30_000 })
    await expect(answer).toBeVisible()
    const approval = reopened.locator('[data-chat-ask="approval"]')
    await expect(approval).toHaveCount(1, { timeout: 30_000 })
    await expect(approval.getByText('Write relay test note', { exact: true })).toBeVisible()
    const allow = approval.getByRole('button', { name: 'Yes', exact: true })
    await expect(allow).toBeEnabled()
    expect(readEvents()).toBe(continued)
    await allow.click()
    const approved = continued + trace('permission-response allow-once')
    await expect.poll(readEvents, { timeout: 10_000 }).toBe(approved)
    await expect(approval).toHaveCount(0)

    const stop = reopened.getByTitle('Stop (Esc)', { exact: true })
    await expect(stop).toBeVisible({ timeout: 30_000 })
    release('finish')
    await expect(stop).toHaveCount(0, { timeout: 30_000 })
    const finished = approved + trace('prompt-result')
    await expect.poll(readEvents).toBe(finished)

    await chatComposer(reopened).click()
    await second.page.keyboard.type(nextMessage)
    await chatSendButton(reopened).click()
    const nextAnswer = reopened.getByText('Grok answered the next message.', { exact: true })
    await expect(nextAnswer).toBeVisible({ timeout: 30_000 })
    await expect(stop).toBeVisible()
    release('finish-next')
    await expect(stop).toHaveCount(0, { timeout: 30_000 })
    await expect(nextAnswer).toHaveCount(1)
    await expect(answer).toHaveCount(1)
    await expect(reopened.getByText(prefix, { exact: true })).toHaveCount(0)
    await expect.poll(readEvents).toBe(finished + trace(prompt(nextMessage), 'prompt-result'))
  } catch (error) {
    await testInfo.attach('Grok conversation events', {
      body: readEvents(),
      contentType: 'text/plain'
    })
    const wire = join(dir, 'provider-wire.log')
    if (existsSync(wire)) {
      await testInfo.attach('Grok provider diagnostics', {
        body: readFileSync(wire, 'utf8'),
        contentType: 'text/plain'
      })
    }
    const history = await readHistory?.().catch(() => undefined)
    if (history) {
      await testInfo.attach('ACP host history', {
        body: JSON.stringify(history, null, 2),
        contentType: 'application/json'
      })
    }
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
