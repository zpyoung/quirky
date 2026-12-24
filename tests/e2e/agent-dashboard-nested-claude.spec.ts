import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readAgentProcess } from '../../src/shared/agent-process-presence-probe'
import { readAgentProcessIdentity } from '../../src/shared/agent-process-presence'
import { expect, test } from './helpers/quirky-app'
import { postClaudeHook, readHookEndpoint } from './helpers/agent-hook-endpoint'
import {
  execInTerminal,
  waitForActivePaneHookDescriptor,
  waitForActivePanePtyId,
  waitForTerminalOutput
} from './helpers/terminal'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const prompt =
  'From the user\'s avatar. The user asked: "ShopScout: next piece is listing watches, but only inside the app, no phone alert'
const nestedPrompt = `=== Transcript of a conversation between a human and Claude Code === [Human]: ${prompt}`
const summary =
  '- Claude Code ran `codex exec` in the background to build the watches (task bk05n7drx) and checked the early build log after 45 seconds. Review, fixes, the PR and the merge had not happened yet.'

test('keeps listing-watches under Working while a nested Stop-hook Claude summarises it', async ({
  electronApp,
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  const ptyId = await waitForActivePanePtyId(page)
  await execInTerminal(page, ptyId, 'echo W45_HOOK_READY')
  await waitForTerminalOutput(page, 'W45_HOOK_READY')
  const pane = await waitForActivePaneHookDescriptor(page)
  const endpoint = await readHookEndpoint(electronApp)
  const observed = await readAgentProcess(process.pid)
  if (observed.verdict !== 'live') {
    throw new Error('The test runner process must be alive')
  }
  const owner = readAgentProcessIdentity({
    pid: process.pid,
    platform: process.platform,
    startTime: observed.startTime
  })
  if (!owner) {
    throw new Error('The test runner must have a verifiable process identity')
  }
  const post = (payload: Record<string, unknown>) =>
    postClaudeHook(endpoint, { ...pane, agentProcess: owner }, payload)
  await page.evaluate((tabId) => {
    const store = window.__store
    const state = store?.getState()
    if (!store || !state?.settings) {
      throw new Error('The app store is unavailable')
    }
    store.setState({
      agentDashboardDrawerOpen: false,
      settings: {
        ...state.settings,
        experimentalAgentDashboardPopout: true,
        experimentalAgentDashboardMode: 'in-window',
        experimentalAgentDashboardShowIdle: true,
        tabAutoGenerateTitle: false
      }
    })
    store.getState().updateTabTitle(tabId, 'in-app-listing-watches')
  }, pane.paneKey.split(':')[0])
  await page.evaluate((worktreeId) => {
    window.__store?.getState().createTab(worktreeId, undefined, undefined, { activate: true })
  }, pane.worktreeId)
  await post({ hook_event_name: 'SessionStart', source: 'startup' })
  await post({ hook_event_name: 'UserPromptSubmit', prompt })
  await post({
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'codex exec', run_in_background: true },
    tool_response: { backgroundTaskId: 'bk05n7drx' }
  })
  await post({
    hook_event_name: 'Stop',
    background_tasks: [
      { id: 'bk05n7drx', type: 'shell', status: 'running', command: 'codex exec' }
    ],
    session_crons: []
  })
  const nestedPane = {
    ...pane,
    agentProcess: { pid: owner.pid + 1, platform: owner.platform, startTime: 'nested-birth' }
  }
  for (const hook of [
    { hook_event_name: 'SessionStart', source: 'startup' },
    { hook_event_name: 'UserPromptSubmit', prompt: nestedPrompt },
    { hook_event_name: 'Stop', background_tasks: [], last_assistant_message: summary }
  ]) {
    await postClaudeHook(endpoint, nestedPane, { ...hook, session_id: 'nested-summariser' })
  }
  await page.getByRole('button', { name: /Agent Dashboard/ }).click()
  const board = page.locator('[data-agent-dashboard-sheet]')
  await expect(board).toBeVisible()
  const working = board.getByRole('region', { name: 'Working', exact: true })
  await expect(working.getByText('in-app-listing-watches', { exact: true })).toBeVisible()
  await expect(
    working.getByText(
      'You ShopScout: next piece is listing watches, but only inside the app, no phone alert',
      { exact: true }
    )
  ).toBeVisible()
  await expect(board.getByText(/=== Transcript of a conversation/)).toHaveCount(0)
  await expect(
    board.getByText(/Review, fixes, the PR and the merge had not happened yet/)
  ).toHaveCount(0)
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate(async (theme) => {
      await window.__store?.getState().updateSettingsOrThrow({
        theme,
        experimentalAgentDashboardPopout: true,
        experimentalAgentDashboardMode: 'in-window',
        experimentalAgentDashboardShowIdle: true,
        tabAutoGenerateTitle: false
      })
    }, theme)
    await expect(board).toBeVisible()
    await expect(working.getByText('in-app-listing-watches', { exact: true })).toBeVisible()
    const cdp = await page.context().newCDPSession(page)
    try {
      await cdp.send('Page.captureScreenshot', { format: 'png' })
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      const screenshot = testInfo.outputPath(
        'appearance-screenshots',
        `claude-nested-hook-working-${theme}.png`
      )
      await mkdir(path.dirname(screenshot), { recursive: true })
      await writeFile(screenshot, Buffer.from(data, 'base64'))
    } finally {
      await cdp.detach()
    }
  }
  await post({
    hook_event_name: 'UserPromptSubmit',
    prompt:
      '<task-notification><task-id>bk05n7drx</task-id><status>completed</status></task-notification>'
  })
  await post({ hook_event_name: 'Stop', background_tasks: [], session_crons: [] })
  await expect(
    board
      .getByRole('region', { name: 'Done', exact: true })
      .getByText('in-app-listing-watches', { exact: true })
  ).toBeVisible()
})
