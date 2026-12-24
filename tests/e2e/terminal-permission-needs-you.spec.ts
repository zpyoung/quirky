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

const COMMAND = '# tidy build output\nrm -rf ~/work/x'

for (const answer of ['Yes', 'No']) {
  test(`Needs you sends ${answer} to a terminal approval and stops counting it while the agent works`, async ({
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
      COMMAND.replaceAll('\n', '\r\n'),
      'Claude Code will automatically block this request in 1:32',
      'Do you want to proceed?'
    ].join('\r\n')
    const running = [
      '\x1b[2J\x1b[H',
      'Copying examples, rerunning checks, retaking screenshots',
      '(ctrl+b to run in background)',
      '✻ Mustering… (5m 31s · ↓ 23.6k tokens)',
      '❯',
      'bypass permissions on · 1 shell · ↓ to manage'
    ].join('\r\n')
    const script = `import os, sys, termios, tty
fd = sys.stdin.fileno()
old = termios.tcgetattr(fd)
selected = 0
def paint():
    lines = [${JSON.stringify(dialog)}]
    lines += [("❯" if selected == i else " ") + " " + str(i + 1) + ". " + label for i, label in enumerate(["Yes", "No"])]
    lines += ["tab to amend · esc to cancel"]
    sys.stdout.write("\\r\\n".join(lines) + "\\r\\n")
    sys.stdout.flush()
try:
    tty.setraw(fd)
    paint()
    while True:
        key = os.read(fd, 1)
        if key in [b"\\r", b"\\n"]:
            break
        if key == b"\\x1b" and os.read(fd, 1) == b"[":
            direction = os.read(fd, 1)
            selected = min(1, selected + 1) if direction == b"B" else max(0, selected - 1)
            paint()
    sys.stdout.write(${JSON.stringify(running)} + "\\r\\nChosen: " + ["Yes", "No"][selected] + "\\r\\n")
    sys.stdout.flush()
    os.read(fd, 1)
finally:
    termios.tcsetattr(fd, termios.TCSADRAIN, old)
`
    await execInTerminal(page, ptyId, `python3 -u -c '${script.replaceAll("'", "'\\''")}'`)
    try {
      await waitForTerminalOutput(page, 'tab to amend · esc to cancel')
      await page.locator('[data-rail-tool="needs-you"]').click()
      const row = page
        .getByTestId('needs-you-panel')
        .locator('[data-needs-you-row]')
        .filter({ hasText: 'Run # tidy build output' })
      await expect(row).toBeVisible()
      await expect(row.getByRole('button', { name: 'Yes', exact: true })).toHaveCount(0)
      await expect(row.getByRole('button', { name: 'Review before deciding' })).toBeVisible()
      await page.screenshot({
        path: testInfo.outputPath('appearance-screenshots/multiline-permission-collapsed.png')
      })
      await row.getByRole('button', { name: 'Review before deciding' }).click()
      await expect(row.locator('pre[data-needs-you-command]')).toHaveText(COMMAND)
      await expect(row.getByRole('button', { name: 'Yes', exact: true })).toBeVisible()
      await expect(row.getByRole('button', { name: 'No', exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '1 needs you', exact: true })).toBeVisible()
      await page.screenshot({
        path: testInfo.outputPath(
          `appearance-screenshots/permission-${answer.toLowerCase()}-waiting.png`
        )
      })

      // terminal setup is human input too; let the two-second input fence expire
      await page.waitForTimeout(2100)
      await row.getByRole('button', { name: answer, exact: true }).click()

      await waitForTerminalOutput(page, `Chosen: ${answer}`)
      await expect(row).toHaveCount(0)
      await expect(
        page.getByRole('button', { name: 'Nothing needs you', exact: true })
      ).toBeVisible()
      await page.screenshot({
        path: testInfo.outputPath(
          `appearance-screenshots/permission-${answer.toLowerCase()}-resumed.png`
        )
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
}
