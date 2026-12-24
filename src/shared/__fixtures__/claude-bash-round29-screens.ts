const RULE = ` ${'╌'.repeat(100)}`

export const CLAUDE_BASH_ROUND29_WARNING =
  'A here-document with an unquoted end marker can run commands of its own'

export const CLAUDE_BASH_ROUND29_SCRIPT = [
  'python3 - <<EOF',
  ...Array.from({ length: 70 }, (_, index) => `print("line ${index + 1}")`),
  'EOF'
].join('\n')

const HEREDOC_OPTIONS = [
  ' ❯ 1. Yes',
  '   2. Yes, and switch to auto mode · auto mode handles these prompts for you',
  '   3. No'
]

/** Both commands from round 29: Claude warns about each, and the tall one is scrolled away. */
export const CLAUDE_BASH_ROUND29_SCREENS = [
  {
    name: 'clipped-unquoted-heredoc',
    command: CLAUDE_BASH_ROUND29_SCRIPT,
    tail: [
      ...CLAUDE_BASH_ROUND29_SCRIPT.split('\n')
        .slice(-41)
        .map((line) => ` │ ${line}`),
      RULE,
      '',
      ` ${CLAUDE_BASH_ROUND29_WARNING}`,
      '',
      ' Do you want to proceed?',
      ...HEREDOC_OPTIONS,
      ' ↑ 36 more lines',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ],
    warning: CLAUDE_BASH_ROUND29_WARNING,
    clipped: true
  },
  {
    name: 'visible-unquoted-heredoc',
    command: 'cat <<EOF\nhello\ngoodbye\nEOF',
    tail: [
      ' Bash command',
      ' Print hello and goodbye lines via unquoted heredoc',
      RULE,
      ' │ cat <<EOF',
      ' │ hello',
      ' │ goodbye',
      ' │ EOF',
      RULE,
      '',
      ` ${CLAUDE_BASH_ROUND29_WARNING}`,
      '',
      ' Do you want to proceed?',
      ...HEREDOC_OPTIONS,
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ],
    warning: CLAUDE_BASH_ROUND29_WARNING,
    clipped: false
  }
]
