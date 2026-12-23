import { test, expect } from './helpers/quirky-app'
import { postClaudeHook, readHookEndpoint } from './helpers/agent-hook-endpoint'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import {
  execInTerminal,
  sendToTerminal,
  waitForActivePaneHookDescriptor,
  waitForActivePanePtyId,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from './helpers/terminal'

const COMMAND = 'rm "$S"/{day,week,narrow}.png'

test('Needs you names a terminal approval and stops counting it while its command runs', async ({
  quirkyPage: page,
  electronApp
}, testInfo) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await ensureTerminalVisible(page)
  await waitForActiveTerminalManager(page)
  const pane = await waitForActivePaneHookDescriptor(page)
  const ptyId = await waitForActivePanePtyId(page)
  const endpoint = await readHookEndpoint(electronApp)
  await postClaudeHook(endpoint, pane, {
    hook_event_name: 'UserPromptSubmit',
    prompt: 'Retake the screenshots'
  })
  await postClaudeHook(endpoint, pane, {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: COMMAND },
    tool_use_id: 'tool-screenshots'
  })
  await postClaudeHook(endpoint, pane, {
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command: COMMAND }
  })

  const dialog = [
    '\x1b[2J\x1b[H',
    'Bash command',
    COMMAND,
    'Claude Code will automatically block this request in 1:32',
    'Do you want to proceed?',
    '❯ 1. Yes',
    '  2. No',
    'tab to amend · esc to cancel'
  ].join('\n')
  const running = [
    '\x1b[2J\x1b[H',
    'Copying examples, rerunning checks, retaking screenshots',
    '(ctrl+b to run in background)',
    '✻ Mustering… (5m 31s · ↓ 23.6k tokens)',
    '❯',
    'bypass permissions on · 1 shell · ↓ to manage'
  ].join('\n')
  const script = `import sys; print(${JSON.stringify(dialog)}, flush=True); sys.stdin.readline(); print(${JSON.stringify(running)}, flush=True); sys.stdin.readline()`
  // the stand-in waits for terminal input and deliberately emits no final tool hook
  await execInTerminal(page, ptyId, `python3 -u -c '${script.replaceAll("'", "'\\''")}'`)
  try {
    await waitForTerminalOutput(page, 'tab to amend · esc to cancel')
    await page.locator('[data-rail-tool="needs-you"]').click()
    const row = page.locator('[data-needs-you-row]').filter({ hasText: `Run ${COMMAND}` })
    await expect(row).toBeVisible()
    await expect(row.getByRole('button', { name: 'Go to terminal' })).toBeVisible()
    await expect(page.getByRole('button', { name: '1 needs you', exact: true })).toBeVisible()
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots/permission-waiting.png')
    })

    await sendToTerminal(page, ptyId, '\n')

    await waitForTerminalOutput(page, 'Mustering…')
    await expect(row).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Nothing needs you', exact: true })).toBeVisible()
    await page.screenshot({
      path: testInfo.outputPath('appearance-screenshots/permission-resumed.png')
    })
  } finally {
    await sendToTerminal(page, ptyId, '\n')
    await postClaudeHook(endpoint, pane, {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: COMMAND },
      tool_use_id: 'tool-screenshots'
    })
    await postClaudeHook(endpoint, pane, { hook_event_name: 'Stop' })
  }
})
