import { describe, expect, it } from 'vitest'
import {
  claudeBashApprovalCommand,
  claudeBashApprovalSelection,
  claudePermissionDeclined
} from './claude-terminal-permission'
import {
  CLAUDE_BASH_PERMISSION_SCREENS,
  CLAUDE_BASH_REMOVAL_WARNING_SCREEN,
  CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS,
  CLAUDE_BASH_TIMEOUT_PERMISSION_SCREENS
} from './__fixtures__/claude-bash-permission-screens'

import { CLAUDE_BASH_ROUND22_SCREENS } from './__fixtures__/claude-bash-round22-screens'
import {
  CLAUDE_ROUND25_LINT,
  CLAUDE_ROUND25_TEST_RUN
} from './__fixtures__/claude-bash-round25-screens'

describe('live Claude Bash permission selection', () => {
  it.each(CLAUDE_BASH_ROUND22_SCREENS)(
    'reads the complete recorded $name dialog and preserves its warning',
    ({ command, tail, deny, warning }) => {
      expect(claudeBashApprovalSelection({ tail }, command)).toMatchObject({
        selected: 0,
        deny,
        warning
      })
      expect(claudeBashApprovalSelection({ tail }, `${command}; rm -rf build`)).toBeNull()
      expect(claudeBashApprovalSelection({ tail }, command.slice(1))).toBeNull()
      expect(claudeBashApprovalSelection({ tail, draft: 'My unsent note' }, command)).toBeNull()
    }
  )

  it.each(
    CLAUDE_BASH_ROUND22_SCREENS.filter(({ name }) => name === 'perm7-refused' || name === 'perm10')
  )('requires both fences and exactly the complete command in $name', ({ command, tail }) => {
    expect(
      claudeBashApprovalSelection({ tail: tail.filter((line) => !line.includes('╌')) }, command)
    ).toBeNull()
    expect(
      claudeBashApprovalSelection(
        {
          tail: tail.flatMap((line) => (line.trim() === command ? [line, ' rm -rf build'] : [line]))
        },
        command
      )
    ).toBeNull()
    expect(
      claudeBashApprovalSelection(
        { tail: tail.map((line) => (line.trim() === command ? `${line}; rm -rf build` : line)) },
        command
      )
    ).toBeNull()
  })

  it.each(CLAUDE_BASH_ROUND22_SCREENS.filter(({ warning }) => warning))(
    'rejects unrecognized or incomplete notices after the command in $name',
    ({ command, tail }) => {
      const changed = tail.map((line) =>
        line.includes("A variable in this command can't be checked")
          ? ' An unrecognized warning; rm -rf build'
          : line
      )
      expect(claudeBashApprovalSelection({ tail: changed }, command)).toBeNull()
      const truncated = tail
        .filter((line) => !line.trim().startsWith('before it runs'))
        .map((line) => line.replace(' before it runs', ''))
      expect(claudeBashApprovalSelection({ tail: truncated }, command)).toBeNull()
    }
  )

  it('keeps rule-looking heredoc lines in an unframed legacy command', () => {
    const command = 'cat <<EOF\n---\ntext\n---\nEOF'
    expect(
      claudeBashApprovalSelection(
        {
          tail: [
            ' Bash command',
            ...command.split('\n').map((line) => `  ${line}`),
            ' Do you want to proceed?',
            ' ❯ 1. Yes',
            '   2. No',
            ' tab to amend · esc to cancel'
          ]
        },
        command
      )
    ).toMatchObject({ selected: 0, deny: 1, warning: false })
  })

  it.each([
    '\u061c',
    '\u200e',
    '\u200f',
    '\u202a',
    '\u202b',
    '\u202c',
    '\u202d',
    '\u202e',
    '\u2066',
    '\u2067',
    '\u2068',
    '\u2069'
  ])('refuses direction-changing characters in commands: %s', (character) => {
    expect(claudeBashApprovalCommand(`# tidy build output\nrm -rf ~/work/${character}x`)).toBeNull()
  })

  it.each([
    CLAUDE_BASH_REMOVAL_WARNING_SCREEN,
    ...CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS.filter(
      (dialog) => dialog.name === 'reported screenshot-removal script'
    ),
    ...CLAUDE_BASH_TIMEOUT_PERMISSION_SCREENS
  ])('preserves Claude’s warning for $command', ({ command, tail }) => {
    expect(claudeBashApprovalSelection({ tail }, command)?.warning).toBe(true)
  })

  it.each(CLAUDE_BASH_PERMISSION_SCREENS)('recognizes $name', ({ command, tail, name }) => {
    expect(claudeBashApprovalSelection({ tail }, command)).toMatchObject({
      selected: name === 'editable persistent permission' ? 1 : 0,
      deny: 3
    })
  })

  it.each([...CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS, ...CLAUDE_BASH_TIMEOUT_PERMISSION_SCREENS])(
    'recognizes $name without relaxing the complete command match',
    ({ command, tail }) => {
      expect(claudeBashApprovalSelection({ tail }, command)).toMatchObject({ selected: 0, deny: 1 })
      expect(claudeBashApprovalSelection({ tail }, `${command}; rm -rf build`)).toBeNull()
      expect(claudeBashApprovalSelection({ tail, draft: 'do not send' }, command)).toBeNull()
    }
  )

  it.each(
    CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS.filter(
      ({ name }) => name !== 'reported screenshot-removal script'
    )
  )('recognizes the indented legacy no-gutter layout for $name', ({ command, tail }) => {
    const framed = tail.map((line) => line.replace(/^ │ /, '  '))
    expect(claudeBashApprovalSelection({ tail: framed }, command)).toBeNull()
    const legacy = framed.filter((line) => line !== ' Run shell command' && !/^ ╌+$/.test(line))
    expect(claudeBashApprovalSelection({ tail: legacy }, command)).toMatchObject({
      selected: 0,
      deny: 1
    })
    expect(claudeBashApprovalSelection({ tail: legacy }, `${command}; rm -rf build`)).toBeNull()
  })

  it('does not treat a space within a painted line as a hard shell newline', () => {
    const dialog = CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS.find(
      ({ name }) => name === 'two shell commands on hard lines'
    )
    if (!dialog) {
      throw new Error('Expected the two-line counterexample')
    }
    const { command, tail } = dialog
    const changed = tail.flatMap((line) => {
      if (line === ' │ cd /tmp') {
        return [' │ cd /tmp ls']
      }
      return line === ' │ ls' ? [] : [line]
    })
    expect(claudeBashApprovalSelection({ tail: changed }, command)).toBeNull()
  })

  it('keeps shell indentation and argument whitespace after hard newlines', () => {
    const screen = {
      tail: [
        ' Bash command',
        ' │ cd /tmp',
        ' │   printf "%s" "a  b"',
        ' ╌╌╌╌╌╌╌╌',
        ' Do you want to proceed?',
        ' ❯ 1. Yes',
        '   2. No',
        ' tab to amend · esc to cancel'
      ]
    }
    expect(claudeBashApprovalSelection(screen, 'cd /tmp\n\n  printf "%s" "a  b"')).toMatchObject({
      selected: 0,
      deny: 1
    })
    expect(claudeBashApprovalSelection(screen, 'cd /tmp\n printf "%s" "a  b"')).toBeNull()
    expect(claudeBashApprovalSelection(screen, 'cd /tmp\n\n  printf "%s" "a b"')).toBeNull()
  })

  it('does not discard a visible trailing space inside a multiline quoted argument', () => {
    const screen = {
      tail: [
        ' Bash command',
        ' │ printf "%s" "a ',
        ' │ b"',
        ' ╌╌╌╌╌╌╌╌',
        ' Do you want to proceed?',
        ' ❯ 1. Yes',
        '   2. No',
        ' tab to amend · esc to cancel'
      ]
    }
    expect(claudeBashApprovalSelection(screen, 'printf "%s" "a\nb"')).toBeNull()
    expect(claudeBashApprovalSelection(screen, 'printf "%s" "a \nb"')).toMatchObject({
      selected: 0,
      deny: 1
    })
  })

  it('preserves rule-looking heredoc content in a legacy no-gutter dialog', () => {
    const screen = {
      tail: [
        ' Bash command',
        '  cat <<EOF',
        '  a',
        '  ---',
        '  b',
        '  EOF',
        ' Do you want to proceed?',
        ' ❯ 1. Yes',
        '   2. No',
        ' tab to amend · esc to cancel'
      ]
    }
    expect(claudeBashApprovalSelection(screen, 'cat <<EOF\na\nb\nEOF')).toBeNull()
    expect(claudeBashApprovalSelection(screen, 'cat <<EOF\na\n---\nb\nEOF')).toMatchObject({
      selected: 0,
      deny: 1
    })
  })

  it('never skips preceding command lines in a no-gutter dialog', () => {
    const screen = {
      tail: [
        ' Bash command',
        '  rm -rf build',
        '  git status --short',
        ' Do you want to proceed?',
        ' ❯ 1. Yes',
        '   2. No',
        ' tab to amend · esc to cancel'
      ]
    }
    expect(claudeBashApprovalSelection(screen, 'git status --short')).toBeNull()
    expect(claudeBashApprovalSelection(screen, 'rm -rf build\ngit status --short')).toMatchObject({
      selected: 0,
      deny: 1
    })
  })

  it('counts an explicit blank gutter row inside a quoted argument', () => {
    const screen = {
      tail: [
        ' Bash command',
        ' │ printf "%s" "a',
        ' │ ',
        ' │ b"',
        ' ╌╌╌╌╌╌╌╌',
        ' Do you want to proceed?',
        ' ❯ 1. Yes',
        '   2. No',
        ' tab to amend · esc to cancel'
      ]
    }
    expect(claudeBashApprovalSelection(screen, 'printf "%s" "a\nb"')).toBeNull()
    expect(claudeBashApprovalSelection(screen, 'printf "%s" "a\n\nb"')).toMatchObject({
      selected: 0,
      deny: 1
    })
  })

  it('does not let the timeout notice swallow another gutter command block', () => {
    const { command, tail } = CLAUDE_BASH_REMOVAL_WARNING_SCREEN
    const changed = tail.flatMap((line) =>
      line.trim() === 'session' ? [line, ' │ ; rm -rf build'] : [line]
    )
    expect(claudeBashApprovalSelection({ tail: changed }, command)).toBeNull()
  })

  it('reads a narrow pane with wrapped choices and footer beyond fourteen lines', () => {
    const tail = [
      'Bash command',
      'Run shell command',
      '│ git status --short',
      'Do you want to proceed?',
      '❯ 1. Yes',
      '  2. Yes, and don’t ask again for',
      '     git status * commands in',
      '     /Users/zpyoung/',
      '     .workday-copy/projects/',
      '     workday-runewright',
      '  3. Yes, and switch to auto mode',
      '     · auto mode handles these',
      '     prompts for you',
      '  4. No',
      'tab to amend · ctrl+x r to report',
      'unwanted prompt · esc to cancel'
    ]
    expect(claudeBashApprovalSelection({ tail }, 'git status --short')).toMatchObject({
      selected: 0,
      deny: 3
    })
  })

  it.each([
    ['❯ 1. Yes', '  3. No'],
    ['❯ 1. Yes', '  2. No', '  3. No'],
    ['❯ 1. Yes', '❯ 2. No'],
    ['  1. Yes', '  2. No'],
    ['❯ 1. Yes', '     for all commands', '  2. No'],
    ['❯ 1. Yes', '  2. No', '     for this command'],
    ['❯ 1. Yes', '  2. Yes, and don’t ask again', '     4. No'],
    ['❯ 1. Yes', '  2. Yes, and don’t ask again', '     › Other', '  3. No']
  ])('rejects ambiguous rows even with a valid footer: %j', (...choices) => {
    expect(
      claudeBashApprovalSelection(
        {
          tail: [
            'Bash command',
            '│ git status --short',
            'Do you want to proceed?',
            ...choices,
            'tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
          ]
        },
        'git status --short'
      )
    ).toBeNull()
  })

  it('preserves the separate dangerous-path warning without accepting another command block', () => {
    const dialog = (extra: string[]) => ({
      tail: [
        'Bash command',
        '│ rm "$S"/day.png',
        '──────────────────────────',
        ...extra,
        'Do you want to proceed?',
        '❯ 1. Yes',
        '  2. No',
        'tab to amend · esc to cancel'
      ]
    })
    expect(
      claudeBashApprovalSelection(
        dialog([
          '│ Dangerous rm operation on possibly-empty variable path: $S/day.png in `rm',
          '│ $S/day.png` (rewrite it as ${S:?}/day.png or use a literal path)',
          '⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended',
          'session'
        ]),
        'rm "$S"/day.png'
      )
    ).toMatchObject({ selected: 0, deny: 1 })
    expect(claudeBashApprovalSelection(dialog(['│ ; rm -rf build']), 'rm "$S"/day.png')).toBeNull()
    expect(claudeBashApprovalSelection(dialog(['; rm -rf build']), 'rm "$S"/day.png')).toBeNull()
  })

  it.each(['╌', '─', '-'])('separates a removal warning behind a %s rule', (rule) => {
    const { command, tail } = CLAUDE_BASH_REMOVAL_WARNING_SCREEN
    const screen = { tail: tail.map((line) => line.replaceAll('╌', rule)) }
    expect(claudeBashApprovalSelection(screen, command)).toMatchObject({ selected: 0, deny: 1 })
    expect(claudeBashApprovalSelection(screen, `${command}; rm -rf build`)).toBeNull()
    expect(claudeBashApprovalSelection(screen, `${command}\nClaude Code can't be sure`)).toBeNull()
  })

  it('refuses a warning used to hide an incomplete command or missing command fence', () => {
    const { command, tail } = CLAUDE_BASH_REMOVAL_WARNING_SCREEN
    expect(
      claudeBashApprovalSelection(
        { tail: tail.map((line) => line.replace('│ rm "$S"/day.png', '│ rm "$S"/day.p')) },
        command
      )
    ).toBeNull()
    expect(
      claudeBashApprovalSelection({ tail: tail.filter((line) => !line.includes('╌')) }, command)
    ).toBeNull()
  })

  it('does not conflate whitespace inside a shell argument', () => {
    expect(
      claudeBashApprovalSelection(
        {
          tail: [
            'Bash command',
            '│ printf "%s" "a b"',
            'Do you want to proceed?',
            '❯ 1. Yes',
            '  2. No',
            'tab to amend · esc to cancel'
          ]
        },
        'printf "%s" "a  b"'
      )
    ).toBeNull()
  })

  it.each([
    { continuation: 'b"', expected: 'printf "%s" "a  b"' },
    { continuation: '  b"', expected: 'printf "%s" "a b"' },
    { continuation: 'b"', expected: 'printf "%s" "a\t b"' }
  ])('keeps wrapped argument whitespace distinct: %j', ({ continuation, expected }) => {
    expect(
      claudeBashApprovalSelection(
        {
          tail: [
            ' Bash command',
            ' │ printf "%s" "a',
            ` │ ${continuation}`,
            ' ╌╌╌╌╌╌╌╌',
            ' Do you want to proceed?',
            ' ❯ 1. Yes',
            '   2. No',
            ' tab to amend · esc to cancel'
          ]
        },
        expected
      )
    ).toBeNull()
  })

  it.each(['git status --short; rm -rf build', 'git status --sho'])(
    'refuses a command that is extended or clipped: %s',
    (rendered) => {
      expect(
        claudeBashApprovalSelection(
          {
            tail: [
              'Bash command',
              `│ ${rendered}`,
              'Do you want to proceed?',
              '❯ 1. Yes',
              '  2. No',
              'tab to amend · esc to cancel'
            ]
          },
          'git status --short'
        )
      ).toBeNull()
    }
  )
})

describe('Claude declining a Bash command', () => {
  it('reads round 25: the newest command interrupted, and not the older one above it', () => {
    expect(claudePermissionDeclined(CLAUDE_ROUND25_LINT.afterNo, CLAUDE_ROUND25_LINT.command)).toBe(
      true
    )
    expect(
      claudePermissionDeclined(CLAUDE_ROUND25_LINT.afterNo, CLAUDE_ROUND25_TEST_RUN.command)
    ).toBe(false)
    expect(
      claudePermissionDeclined(CLAUDE_ROUND25_LINT.closedWithoutAnswer, CLAUDE_ROUND25_LINT.command)
    ).toBe(false)
    expect(claudePermissionDeclined(CLAUDE_ROUND25_LINT.tail, CLAUDE_ROUND25_LINT.command)).toBe(
      false
    )
    expect(claudePermissionDeclined(CLAUDE_ROUND25_LINT.afterNo, 'pnpm lint --fix')).toBe(false)
  })

  it('matches a long command that Claude wrapped in the middle of a path', () => {
    expect(
      claudePermissionDeclined(CLAUDE_ROUND25_TEST_RUN.afterNo, CLAUDE_ROUND25_TEST_RUN.command)
    ).toBe(true)
  })

  it('matches the start of a command Claude shortened with an ellipsis', () => {
    const command = [
      "ls src/commands/branch src/commands/config; git log --all --oneline -i --grep='rename' | head;",
      "git log --all --oneline --not origin/main --diff-filter=A --name-only -- 'src/commands/*rename*'",
      "'src/commands/*move*' ; for w in $(git worktree list --porcelain | awk '/^worktree /{print $2}');",
      'do s=$(git -C "$w" status --short | wc -l); echo "$w $s"; done'
    ].join(' ')
    // copied from a real terminal read of a Pando Claude after No
    const screen = [
      '  Read 2 files, no result recorded for 1 other call, did not run 1 other call',
      "  ⎿  $ ls src/commands/branch src/commands/config; git log --all --oneline -i --grep='rename' | head;",
      "     git log --all --oneline --not origin/main --diff-filter=A --name-only -- 'src/commands/*rename*'",
      "     'src/commands/*move*' ; for w in $(git worktree list --porcelain | awk '/^worktree /{print $2}');",
      '     do s=$(…',
      '  ⎿  Interrupted · What should Claude do instead?',
      '─'.repeat(103),
      '❯',
      '─'.repeat(103),
      '  ⏵⏵ bypass permissions on (shift+tab to cycle)'
    ]
    expect(claudePermissionDeclined(screen, command)).toBe(true)
    expect(claudePermissionDeclined(screen, `cd /tmp; ${command}`)).toBe(false)
    expect(
      claudePermissionDeclined(
        screen.map((line) => (line === '❯' ? '❯ go on with the docs' : line)),
        command
      )
    ).toBe(false)
  })
})
