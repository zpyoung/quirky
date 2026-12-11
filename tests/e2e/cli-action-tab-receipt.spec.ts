import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

test('action run returns the tab it created and the tab it switched back to', async ({
  electronApp,
  quirkyPage
}) => {
  await waitForSessionReady(quirkyPage)
  const worktreeId = await waitForActiveWorktree(quirkyPage)
  const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const focusedTab = () =>
    quirkyPage.evaluate((id) => window.__store?.getState().getActiveTab(id)?.id, worktreeId)
  const runAction = async (actionId: string): Promise<unknown> => {
    const result = await runProcess({
      program: process.execPath,
      args: [join(process.cwd(), 'out', 'cli', 'index.js'), 'action', 'run', actionId, '--json'],
      env: { ...process.env, QUIRKY_USER_DATA_PATH: userDataDir },
      timeoutMs: 30_000
    })
    expect(result.code, result.stderr).toBe(0)
    return JSON.parse(result.stdout).result
  }

  await expect.poll(focusedTab).toEqual(expect.any(String))
  const priorTabId = await focusedTab()
  const opened = await runAction('tab.newTerminal')
  const newTabId = await focusedTab()
  expect(newTabId).not.toBe(priorTabId)
  expect(opened).toEqual({ claimed: true, tabId: newTabId })

  expect(await runAction('tab.previousAllTypes')).toEqual({ claimed: true, tabId: priorTabId })
  expect(await focusedTab()).toBe(priorTabId)
})
