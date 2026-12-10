import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { readDaemonPidRecord } from '../../src/main/daemon/daemon-endpoint-incarnation'
import { PROTOCOL_VERSION } from '../../src/main/daemon/daemon-protocol-version'
import { getDaemonPidPath } from '../../src/main/daemon/daemon-spawner'
import { createTerminalTabFromMenu } from './helpers/terminal-tab-menu'
import { expect, test } from './helpers/quirky-app'
import { TEST_REPO_PATH_FILE } from './global-setup'
import { buildShellCommandFromArgv } from '../../src/shared/tui-agent-startup-shell'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { createChatOnHost } from './helpers/structured-claude-stub'
import { chatComposer, chatSendButton, chatView } from './helpers/native-chat-view'
import { attachRepoAndOpenTerminal, createRestartSession } from './helpers/quirky-restart'
import { waitForSessionReady } from './helpers/store'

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

function providerEvents(dir: string): { event: string; pid: number }[] {
  const contents = readFileSync(join(dir, 'provider.jsonl'), 'utf8')
  return contents
    .slice(0, contents.lastIndexOf('\n'))
    .split('\n')
    .map((line) => {
      const value: unknown = JSON.parse(line)
      if (
        typeof value !== 'object' ||
        value === null ||
        !('event' in value) ||
        typeof value.event !== 'string' ||
        !('pid' in value) ||
        typeof value.pid !== 'number'
      ) {
        throw new Error('Codex test agent wrote an invalid event')
      }
      return { event: value.event, pid: value.pid }
    })
}

test('the same Codex turn keeps writing while the application upgrades from daemon v52', async (// oxlint-disable-next-line no-empty-pattern -- This restart test owns both app launches.
{}, testInfo) => {
  test.setTimeout(150_000)
  const repoPath = readFileSync(TEST_REPO_PATH_FILE, 'utf8').trim()
  const dir = mkdtempSync(join(tmpdir(), 'quirky-codex-relay-'))
  const command = join(dir, 'codex')
  const fixture = join(process.cwd(), 'tests/e2e/fixtures/structured-codex-relay-stub.cjs')
  const wrapper = buildShellCommandFromArgv([process.execPath, fixture, dir], 'posix')
  writeFileSync(command, `#!/bin/sh\nexec ${wrapper} "$@"\n`, { mode: 0o700 })
  const restart = createRestartSession(testInfo)
  const runtimeDir = join(restart.userDataDir, 'daemon')
  const oldDaemon = () => readDaemonPidRecord(getDaemonPidPath(runtimeDir, 52))
  const newDaemon = () => readDaemonPidRecord(getDaemonPidPath(runtimeDir, PROTOCOL_VERSION))
  let app: ElectronApplication | undefined
  try {
    const first = await restart.launch({
      appEntry: join(process.cwd(), '.e2e-v52', 'out', 'main', 'index.js')
    })
    app = first.app
    const worktreeId = await attachRepoAndOpenTerminal(first.page, repoPath)
    await waitForSessionReady(first.page)
    await first.page.evaluate(async (codex) => {
      await window.__store?.getState().updateSettings({ agentCmdOverrides: { codex } })
    }, buildFakeAgentCommandOverride(command))
    const sessionId = await createChatOnHost(first.page, worktreeId, 'codex')
    await activateChat(first.page, worktreeId, sessionId)
    const chat = chatView(first.page)
    await chatComposer(chat).click()
    await first.page.keyboard.type('Continue this turn across the restart')
    await chatSendButton(chat).click()
    await expect(chat.getByText('Before restart.')).toBeVisible({ timeout: 30_000 })
    const active = providerEvents(dir).find((entry) => entry.event === 'turn-start')
    if (!active) {
      throw new Error('No Codex process accepted the turn')
    }
    const owner = oldDaemon()
    expect(owner?.pid).toBeGreaterThan(0)
    expect(owner?.launchNonce).toBeTruthy()
    expect(newDaemon()).toBeNull()

    await restart.close(first.app)
    app = undefined
    writeFileSync(join(dir, 'continue'), 'continue')
    const continued = join(dir, 'continued')
    await expect
      .poll(() => existsSync(continued) && readFileSync(continued, 'utf8'), { timeout: 10_000 })
      .toBe(String(active.pid))

    const second = await restart.launch()
    app = second.app
    await waitForSessionReady(second.page)
    await createTerminalTabFromMenu(second.page)
    await expect.poll(() => newDaemon()?.pid, { timeout: 30_000 }).toBeGreaterThan(0)
    expect(newDaemon()?.pid).not.toBe(owner?.pid)
    expect(oldDaemon()).toMatchObject({ pid: owner?.pid, launchNonce: owner?.launchNonce })
    console.log(
      `Retained v52 daemon ${owner?.pid}; new v${PROTOCOL_VERSION} daemon ${newDaemon()?.pid}; Codex PID ${active.pid}`
    )
    await activateChat(second.page, worktreeId, sessionId)
    const reopened = chatView(second.page)
    const answer = reopened.getByText('Before restart. Produced while closed.', { exact: true })
    await expect(answer).toBeVisible({ timeout: 30_000 })
    const stop = reopened.getByTitle('Stop (Esc)', { exact: true })
    await expect(stop).toBeVisible()
    writeFileSync(join(dir, 'finish'), 'finish')
    await expect(stop).toHaveCount(0)
    await expect(answer).toHaveCount(1)
    const events = providerEvents(dir)
    expect(events.filter(({ event }) => event === 'turn-start')).toEqual([active])
    expect(events.filter(({ event, pid }) => event === 'initialize' && pid === active.pid)).toEqual(
      [{ event: 'initialize', pid: active.pid }]
    )
    expect(events).toContainEqual({ event: 'thread-read', pid: active.pid })
    expect(events.filter(({ event }) => event === 'thread/resume')).toEqual([])
  } finally {
    await restart.dispose(app)
    rmSync(dir, { recursive: true, force: true })
  }
})
