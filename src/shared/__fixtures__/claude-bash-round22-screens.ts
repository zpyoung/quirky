/** Permission blocks transcribed from round 22's Pando terminal screenshots and companion text. */
export const CLAUDE_BASH_ROUND22_SCREENS = [
  {
    name: 'perm7-refused',
    command: 'grep -nE "^#{2,4} |pando (open|unlock)" README.md | head -60',
    deny: 3,
    warning: false,
    tail: [
      ' Bash command',
      ' Find the command list in the README',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' grep -nE "^#{2,4} |pando (open|unlock)" README.md | head -60',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and don’t ask again for: grep -nE "^#{2,4} |pando (open|unlock)" README.md',
      '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
      '   4. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
  },
  {
    name: 'perm10',
    command: 'pnpm lint 2>&1 | grep -B8 -E " error " ; git status --short',
    deny: 3,
    warning: false,
    tail: [
      ' Bash command',
      ' Find the lint error and list changed files',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' pnpm lint 2>&1 | grep -B8 -E " error " ; git status --short',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and don’t ask again for: pnpm lint *',
      '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
      '   4. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
  },
  {
    name: 'perm6',
    command:
      'grep -nE "^#{2,4} |pando (open|unlock|note)" README.md | head -60; head -20 CHANGELOG.md; grep -nE "unlock|open" src/commands/DESIGN.md plugin -r | head',
    deny: 3,
    warning: false,
    tail: [
      ' Bash command',
      ' Find where commands are documented',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' │ grep -nE "^#{2,4} |pando (open|unlock|note)" README.md | head -60; head -20 CHANGELOG.md; grep -nE',
      ' │  "unlock|open" src/commands/DESIGN.md plugin -r | head',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and don’t ask again for: grep -nE "^#{2,4} |pando (open|unlock|note)" README.md',
      '   3. Yes, and switch to auto mode',
      '   4. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
  },
  ...[
    {
      name: 'perm5-narrow',
      commandLines: [
        'pnpm build >/dev/null && CLI=$PWD/bin/run.js;',
        ' [ -f $CLI ] || ls bin',
        'S="/private/tmp/claude-502/-Users-zpyoung--wor',
        'kday-copy-home-quirky-workspaces-workday-pando',
        '-wrk4-31-pando-rename/04a9def7-3d64-4c06-9872-',
        '06bcbb540927/scratchpad/demo"; mkdir -p',
        ' "$S/main" && cd "$S/main" && git init -qb',
        ' main && git commit -qm i --allow-empty && git',
        ' worktree add -qb login ../login',
        'cd ../login && node $CLI rename login sign-in;',
        ' echo "exit $?"; cd ../main && time node $CLI',
        ' rename login sign-in; git worktree list'
      ],
      warningLines: [" A variable in this command can't be checked", ' before it runs'],
      autoLines: [
        '   2. Yes, and switch to auto mode · auto mode',
        '      handles these prompts for you'
      ]
    },
    {
      name: 'perm5-wide-yes',
      commandLines: [
        'pnpm build >/dev/null && CLI=$PWD/bin/run.js; [ -f $CLI ] || ls bin',
        'S="/private/tmp/claude-502/-Users-zpyoung--workday-copy-home-quirky-workspaces-workday-pando-wrk4-3',
        '1-pando-rename/04a9def7-3d64-4c06-9872-06bcbb540927/scratchpad/demo"; mkdir -p "$S/main" && cd',
        ' "$S/main" && git init -qb main && git commit -qm i --allow-empty && git worktree add -qb login',
        ' ../login',
        'cd ../login && node $CLI rename login sign-in; echo "exit $?"; cd ../main && time node $CLI rename',
        ' login sign-in; git worktree list'
      ],
      warningLines: [" A variable in this command can't be checked before it runs"],
      autoLines: ['   2. Yes, and switch to auto mode']
    }
  ].map(({ name, commandLines, warningLines, autoLines }) => ({
    name,
    command:
      'pnpm build >/dev/null && CLI=$PWD/bin/run.js; [ -f $CLI ] || ls bin\nS="/private/tmp/claude-502/-Users-zpyoung--workday-copy-home-quirky-workspaces-workday-pando-wrk4-31-pando-rename/04a9def7-3d64-4c06-9872-06bcbb540927/scratchpad/demo"; mkdir -p "$S/main" && cd "$S/main" && git init -qb main && git commit -qm i --allow-empty && git worktree add -qb login ../login\ncd ../login && node $CLI rename login sign-in; echo "exit $?"; cd ../main && time node $CLI rename login sign-in; git worktree list',
    deny: 2,
    warning: true,
    tail: [
      ' Bash command',
      ' Build and try rename on a throwaway repo',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ...commandLines.map((line) => ` │ ${line}`),
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ...warningLines,
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      ...autoLines,
      '   3. No',
      ' tab to amend · esc to cancel'
    ]
  }))
]
