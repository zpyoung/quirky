import { describe, expect, it } from 'vitest'
import { claudeBashApprovalSelection as baseline } from './claude-terminal-permission-baseline.test-fixture'
import { claudeBashApprovalSelection as candidate } from './claude-terminal-permission'
import {
  CLAUDE_BASH_PERMISSION_SCREENS,
  CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS,
  CLAUDE_BASH_TIMEOUT_PERMISSION_SCREENS,
  CLAUDE_BASH_REMOVAL_WARNING_SCREEN
} from './__fixtures__/claude-bash-permission-screens'

const screens = [
  ...CLAUDE_BASH_PERMISSION_SCREENS,
  ...CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS,
  ...CLAUDE_BASH_TIMEOUT_PERMISSION_SCREENS,
  { name: 'shell-parsing warning', ...CLAUDE_BASH_REMOVAL_WARNING_SCREEN },
  ...CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS.filter(
    ({ name }) => name !== 'reported screenshot-removal script'
  ).map(({ name, command, tail }) => ({
    name: `legacy no-gutter ${name}`,
    command,
    tail: tail
      .filter((line) => line !== ' Run shell command' && !/^ ╌+$/.test(line))
      .map((line) => line.replace(/^ │ /, '  '))
  }))
]

describe('CI-only comparison with origin/workday/feature at d72e36487a4', () => {
  it.each(screens)('preserves or adds support for $name', ({ name, command, tail }) => {
    const before = baseline({ tail }, command)
    const after = candidate({ tail }, command)
    console.info(`${name}: base=${JSON.stringify(before)} candidate=${JSON.stringify(after)}`)
    expect(after).not.toBeNull()
    if (before) {
      expect(after).toMatchObject(before)
    }
  })

  it.each(CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS)(
    'intentionally refuses ambiguous no-gutter descriptions and warnings for $name',
    ({ command, tail }) => {
      const screen = { tail: tail.map((line) => line.replace(/^ │ /, '  ')) }
      expect(baseline(screen, command)).not.toBeNull()
      expect(candidate(screen, command)).toBeNull()
    }
  )

  it.each([
    {
      name: 'changed spacing inside a quoted argument',
      command: 'printf "%s" "a  b"',
      shown: 'printf "%s" "a b"'
    },
    {
      name: 'extended command',
      command: 'git status --short',
      shown: 'git status --short; rm -rf build'
    },
    {
      name: 'changed shell newline inside a painted line',
      command: 'cd /tmp\nls',
      shown: 'cd /tmp ls'
    }
  ])('intentionally refuses $name that the base matched loosely', ({ command, shown }) => {
    const screen = {
      tail: [
        ' Bash command',
        ` │ ${shown}`,
        ' ╌╌╌╌╌╌╌╌',
        ' Do you want to proceed?',
        ' ❯ 1. Yes',
        '   2. No',
        ' tab to amend · esc to cancel'
      ]
    }
    expect(baseline(screen, command)).not.toBeNull()
    expect(candidate(screen, command)).toBeNull()
  })
})
