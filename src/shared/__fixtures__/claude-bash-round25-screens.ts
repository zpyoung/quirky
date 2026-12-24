/** Claude screens transcribed from round 25's slow-tests-check terminal, before and after No. */
const PROMPT_RULE = '─'.repeat(103)

const TEST_RUN_COMMAND =
  'pnpm test:run --reporter=default --reporter=json --outputFile="/private/tmp/claude-502/-Users-zpyoung--workday-copy-home-quirky-workspaces-workday-pando-slow-tests-check/5334506c-9c31-494b-8a6e-1d540494cb5a/scratchpad/unit.json"'

const TRANSCRIPT = [
  ' ▐▛███▜▌   Claude Code v2.1.358',
  '▝▜█████▛▘  Sonnet 5.6 · Claude subscription',
  '  ▘▘ ▝▝    ~/quirky/workspaces/workday-pando/slow-tests-check',
  '  ✉ You’ve got mail · a letter from the Claude Code team · /letter to open',
  '❯ Install what the repo needs, run its tests once, then its linter. Use one short command at a time.',
  '  Tell me which tests are slow or flaky. Change nothing.',
  '  Listed 1 directory, ran 2 shell commands, did not run 1 other call · 1 failed',
  '  ⎿  $ pnpm test:run --reporter=default --reporter=json',
  '     --outputFile="/private/tmp/claude-502/-Users-zpyoung--workday-copy-home-quirky-workspaces-workday-',
  '     pando-slow-tests-check/5334506c-9c31-494b-8a6e-1d540494cb5a/scratchpad/unit.json"',
  '  ⎿  Interrupted · What should Claude do instead?',
  '❯ Just run pnpm test:run, nothing after it.'
]

const PROMPT_BOX = [PROMPT_RULE, '❯', PROMPT_RULE, '  ⏸ manual mode on']

export const CLAUDE_ROUND25_LINT = {
  command: 'pnpm lint',
  deny: 3,
  warning: false,
  /** perm6-before.png: the dialog asking for pnpm lint, under the earlier declined test run. */
  tail: [
    ...TRANSCRIPT,
    '  Running the linter',
    '  ⎿  $ pnpm lint',
    PROMPT_RULE,
    ' Bash command',
    ' Run the linter',
    ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
    ' pnpm lint',
    ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and don’t ask again for: pnpm lint *',
    '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
    '   4. No',
    ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
  ],
  /** perm6-after-no.png: Claude stopped at once and asks what to do instead. */
  afterNo: [
    ...TRANSCRIPT,
    '  Ran 1 shell command, did not run 1 other call, searched memories',
    '  ⎿  $ pnpm lint',
    '  ⎿  Interrupted · What should Claude do instead?',
    ...PROMPT_BOX
  ],
  /** The dialog closed but only the earlier test run's interrupt is on screen. */
  closedWithoutAnswer: [...TRANSCRIPT, '  Running the linter', '  ⎿  $ pnpm lint', ...PROMPT_BOX]
}

/** perm4-after-no.png: the test run declined, its path broken mid-word across screen lines. */
export const CLAUDE_ROUND25_TEST_RUN = {
  command: TEST_RUN_COMMAND,
  afterNo: [...TRANSCRIPT.slice(0, -1), ...PROMPT_BOX]
}
