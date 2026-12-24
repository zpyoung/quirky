import { test, expect } from './helpers/quirky-app'
import { postClaudeHook, readHookEndpoint } from './helpers/agent-hook-endpoint'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import {
  execInTerminal,
  resolveActiveTabId,
  sendToTerminal,
  waitForActivePaneHookDescriptor,
  waitForActivePanePtyId,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from './helpers/terminal'

import { CLAUDE_BASH_ROUND22_SCREENS } from '../../src/shared/__fixtures__/claude-bash-round22-screens'
import { expectTerminalAccessibilityText } from './helpers/terminal-accessibility-tree'
import { CLAUDE_BASH_ROUND24_SCREENS } from '../../src/shared/__fixtures__/claude-bash-round24-screens'
import { CLAUDE_BASH_ROUND29_SCREENS } from '../../src/shared/__fixtures__/claude-bash-round29-screens'

const permissions = [
  {
    name: 'multiline',
    command: '# tidy build output\nrm -rf ~/work/x',
    lines: [
      'Bash command',
      '# tidy build output',
      'rm -rf ~/work/x',
      'Claude Code will automatically block this request in 1:32'
    ],
    labels: ['Yes', 'No'],
    review: true,
    terminalOnly: false,
    warning: null,
    moreLines: null
  },
  {
    name: 'countdown',
    command: 'rm $S/*.png; node $S/shot.mjs $S; echo $?; ls $S/*.png',
    lines: [
      ' Bash command',
      ' Retake the week screenshots',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' │ rm $S/*.png; node $S/shot.mjs $S; echo $?; ls $S/*.png',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' ⚠ Claude Code will automatically block this request in 1:32,',
      ' to avoid holding up an unattended',
      ' session'
    ],
    labels: ['Yes', 'No'],
    review: false,
    terminalOnly: false,
    warning:
      '⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended session',
    moreLines: null
  },
  ...CLAUDE_BASH_ROUND22_SCREENS.filter(
    ({ name }) => name === 'perm7-refused' || name === 'perm10'
  ).map((dialog) => ({
    name: dialog.name,
    command: dialog.command,
    lines: dialog.tail.slice(0, dialog.tail.indexOf(' Do you want to proceed?')),
    labels: dialog.tail.flatMap((line) => {
      const row = /^\s*(?:❯\s*)?\d+\. (.+)$/.exec(line)
      return row ? [row[1]] : []
    }),
    review: false,
    terminalOnly: false,
    warning: null,
    moreLines: null
  })),
  ...CLAUDE_BASH_ROUND24_SCREENS.map((dialog) => ({
    name: dialog.name,
    command: dialog.command,
    lines: dialog.tail.slice(0, dialog.tail.indexOf(' Do you want to proceed?')),
    labels: ['Yes', 'Yes, and don’t ask again', 'Yes, and switch to auto mode', 'No'],
    review: false,
    terminalOnly: true,
    warning: dialog.warning,
    moreLines: dialog.tail.find((line) => line.includes('more lines'))?.trim() ?? null
  })),
  ...CLAUDE_BASH_ROUND29_SCREENS.map((dialog) => ({
    name: dialog.name,
    command: dialog.command,
    lines: dialog.tail.slice(0, dialog.tail.indexOf(' Do you want to proceed?')),
    labels: dialog.tail.flatMap((line) => {
      const row = /^\s*(?:❯\s*)?\d+\. (.+)$/.exec(line)
      return row ? [row[1]] : []
    }),
    review: false,
    terminalOnly: true,
    warning: dialog.warning,
    moreLines: dialog.tail.find((line) => line.includes('more lines'))?.trim() ?? null
  }))
]

const replays = permissions.flatMap((permission) =>
  permission.name === 'multiline'
    ? [
        { ...permission, paintBeforeHook: false },
        { ...permission, name: 'dialog-before-hook', paintBeforeHook: true }
      ]
    : [{ ...permission, paintBeforeHook: false }]
)

for (const { permission, answer } of replays.flatMap((permission) =>
  (permission.terminalOnly
    ? ['terminal']
    : permission.paintBeforeHook
      ? ['Yes']
      : ['Yes', 'No']
  ).map((answer) => ({ permission, answer }))
)) {
  test(`${permission.terminalOnly ? 'Needs you opens the terminal for' : `Needs you sends ${answer} to`} ${permission.name}`, async ({
    quirkyPage: page,
    electronApp
  }, testInfo) => {
    const COMMAND = permission.command
    await waitForSessionReady(page)
    if (permission.terminalOnly) {
      await page.setViewportSize({ width: 1800, height: 1100 })
    }
    await waitForActiveWorktree(page)
    await ensureTerminalVisible(page)
    await waitForActiveTerminalManager(page)
    const pane = await waitForActivePaneHookDescriptor(page)
    const tabId = await resolveActiveTabId(page)
    if (!tabId) {
      throw new Error('Expected the terminal tab to be active')
    }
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
    const requestPermission = () =>
      postClaudeHook(endpoint, pane, {
        hook_event_name: 'PermissionRequest',
        tool_name: 'Bash',
        tool_input: { command: COMMAND }
      })
    if (!permission.paintBeforeHook) {
      await requestPermission()
    }

    const dialog = ['\x1b[2J\x1b[H', ...permission.lines, 'Do you want to proceed?'].join('\r\n')
    const running = [
      '\x1b[2J\x1b[H',
      'Copying examples, rerunning checks, retaking screenshots',
      '(ctrl+b to run in background)',
      '✻ Mustering… (5m 31s · ↓ 23.6k tokens)',
      '❯',
      'bypass permissions on · 1 shell · ↓ to manage'
    ].join('\r\n')
    const script = `import os, sys, termios, textwrap, tty
fd = sys.stdin.fileno()
old = termios.tcgetattr(fd)
selected = 0
labels = ${JSON.stringify(permission.labels)}
def paint():
    lines = [${JSON.stringify(dialog)}]
    for i, label in enumerate(labels):
        prefix = ("❯" if selected == i else " ") + " " + str(i + 1) + ". "
        lines += textwrap.wrap(label, width=os.get_terminal_size(fd).columns - 1, initial_indent=prefix, subsequent_indent="     ", break_long_words=False, break_on_hyphens=False)
    if ${permission.moreLines ? 'True' : 'False'}:
        lines += [${JSON.stringify(permission.moreLines ?? '')}]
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
            selected = (selected + (1 if direction == b"B" else -1)) % len(labels)
            paint()
    sys.stdout.write(${JSON.stringify(running)} + "\\r\\nChosen: " + labels[selected] + "\\r\\n")
    sys.stdout.flush()
    os.read(fd, 1)
finally:
    termios.tcsetattr(fd, termios.TCSADRAIN, old)
`
    await execInTerminal(page, ptyId, `python3 -u -c '${script.replaceAll("'", "'\\''")}'`)
    try {
      await waitForTerminalOutput(page, 'tab to amend · esc to cancel')
      if (permission.paintBeforeHook) {
        await requestPermission()
      }
      await page.locator('[data-rail-tool="needs-you"]').click()
      const row = page
        .getByTestId('needs-you-panel')
        .locator('[data-needs-you-row]')
        .filter({ hasText: `Run ${COMMAND.split('\n')[0]}` })
      await expect(row).toBeVisible()
      if (permission.terminalOnly) {
        await expect(row.getByRole('button', { name: 'Yes', exact: true })).toHaveCount(0)
        await expect(row.getByRole('button', { name: 'No', exact: true })).toHaveCount(0)
        await expect(row.getByRole('button', { name: 'Go to terminal', exact: true })).toBeVisible()
        if (permission.warning) {
          await expect(row.getByText(permission.warning, { exact: true })).toBeVisible()
        }
        const clippedNote = row.getByText(
          "Claude's screen can't show the whole command, so answer it in the terminal.",
          { exact: true }
        )
        await expect(clippedNote).toHaveCount(permission.moreLines ? 1 : 0)
        await page.screenshot({
          path: testInfo.outputPath(`appearance-screenshots/${permission.name}-terminal-only.png`)
        })
        await row.getByRole('button', { name: /^Run / }).click()
        await expect(row.locator('pre[data-needs-you-command]')).toHaveText(COMMAND)
        if (permission.warning) {
          await expect(row.getByText(permission.warning, { exact: true })).toBeVisible()
        }
        await page.screenshot({
          path: testInfo.outputPath(
            `appearance-screenshots/${permission.name}-terminal-only-opened.png`
          )
        })
        await expect(row.getByRole('button', { name: 'Yes', exact: true })).toHaveCount(0)
        await expect(row.getByRole('button', { name: 'No', exact: true })).toHaveCount(0)
        await row.getByRole('button', { name: 'Go to terminal', exact: true }).click()
        await expect(page.getByRole('textbox', { name: 'Terminal input' })).toBeFocused()
        return
      }
      if (permission.review) {
        await expect(row.getByRole('button', { name: 'Yes', exact: true })).toHaveCount(0)
        await expect(row.getByRole('button', { name: 'Review before deciding' })).toBeVisible()
        await page.screenshot({
          path: testInfo.outputPath('appearance-screenshots/multiline-permission-collapsed.png')
        })
        await row.getByRole('button', { name: 'Review before deciding' }).click()
        await expect(row.locator('pre[data-needs-you-command]')).toHaveText(COMMAND)
      }
      await expect(row.getByRole('button', { name: 'Yes', exact: true })).toBeVisible()
      await expect(row.getByRole('button', { name: 'No', exact: true })).toBeVisible()
      if (permission.warning) {
        await expect(row.getByText(permission.warning, { exact: true })).toBeVisible()
      }
      await expect(page.getByRole('button', { name: '1 needs you', exact: true })).toBeVisible()
      await page.screenshot({
        path: testInfo.outputPath(
          `appearance-screenshots/${permission.name}-${answer.toLowerCase()}-waiting.png`
        )
      })

      // terminal setup is human input too; let the two-second input fence expire
      await page.waitForTimeout(2100)
      await row.getByRole('button', { name: answer, exact: true }).click()

      await expectTerminalAccessibilityText(page, tabId, `Chosen: ${answer}`)
      await expect(row).toHaveCount(0)
      await expect(
        page.getByRole('button', { name: 'Nothing needs you', exact: true })
      ).toBeVisible()
      await page.screenshot({
        path: testInfo.outputPath(
          `appearance-screenshots/${permission.name}-${answer.toLowerCase()}-resumed.png`
        )
      })
    } finally {
      await sendToTerminal(page, ptyId, permission.terminalOnly ? '\n\n' : '\n')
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
