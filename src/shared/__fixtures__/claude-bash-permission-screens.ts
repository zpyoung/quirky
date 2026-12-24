/** Claude Code 2.1.357 permission text transcribed from the reported terminal screens. */
export const CLAUDE_BASH_PERMISSION_SCREENS = [
  {
    name: 'wrapped directory access',
    command:
      'git fetch -q; git status -sb; git log --oneline -3 origin/main; git worktree list; ls; cat README.md | head -60; cat package.json; ls ~/.claude/references/repos/ 2>/dev/null',
    tail: [
      ' Bash command',
      ' Run shell command',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' │ git fetch -q; git status -sb; git log --oneline -3 origin/main; git worktree list; ls; cat',
      ' │  README.md | head -60; cat package.json; ls ~/.claude/references/repos/ 2>/dev/null',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and allow access to /Users/zpyoung/.workday-copy/home/.claude/references and git fetch *',
      '      commands',
      '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
      '   4. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
  },
  {
    name: 'wrapped command prefixes and folder',
    command:
      "git log --oneline c230c76..origin/main; git branch -a | grep -iE 'time|duration|length|long|over|WRK'; gh pr list --state all --limit 20; git grep -niE 'game over|gameover|game-over|duration|elapsed|run length' origin/main -- apps packages ':!*lock*' | head -60; git ls-tree --name-only origin/main; git ls-tree -r --name-only origin/main apps packages | grep -v fixtures | head -120",
    tail: [
      ' Bash command',
      ' Run shell command',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' │ git log --oneline c230c76..origin/main; git branch -a | grep -iE',
      " │ 'time|duration|length|long|over|WRK'; gh pr list --state all --limit 20; git grep -niE 'game",
      " │ over|gameover|game-over|duration|elapsed|run length' origin/main -- apps packages ':!*lock*' |",
      ' │ head -60; git ls-tree --name-only origin/main; git ls-tree -r --name-only origin/main apps',
      ' │ packages | grep -v fixtures | head -120',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and don’t ask again for gh pr * and git ls-tree * commands in',
      '      /Users/zpyoung/.workday-copy/projects/workday-runewright',
      '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
      '   4. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
  },
  {
    name: 'editable persistent permission',
    command:
      "git log -20 --format='%h %ad %s' --date=short && ls . docs && cat README.md docs/open-questions.md && gh pr list --state open --limit 20",
    tail: [
      ' Bash command',
      ' Review recent merges, docs, and open pull requests',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      " │ git log -20 --format='%h %ad %s' --date=short && ls . docs && cat README.md docs/open-questions.md",
      ' │  && gh pr list --state open --limit 20',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' Do you want to proceed?',
      '   1. Yes',
      ' ❯ 2. Yes, and don’t ask again for: gh pr *',
      '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
      '   4. No',
      ' ctrl+x r to report unwanted prompt · esc to cancel'
    ]
  },
  {
    name: 'wrapped multiple prefixes',
    command:
      'git fetch -q --dry-run 2>&1; gh pr list --state all --limit 30 --json number,title,state,mergedAt; cat docs/roadmap.md; gh issue list --limit 20; git ls-remote origin main',
    tail: [
      ' Bash command',
      ' List pull requests, issues, and the roadmap',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' │ git fetch -q --dry-run 2>&1; gh pr list --state all --limit 30 --json number,title,state,mergedAt;',
      ' │  cat docs/roadmap.md; gh issue list --limit 20; git ls-remote origin main',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and don’t ask again for git fetch *, gh pr *, gh issue *, and git ls-remote * commands in',
      '      /Users/zpyoung/.workday-copy/projects/workday-runewright',
      '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
      '   4. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
  }
]

const screenshotCommandLines = [
  'S=/private/tmp/claude-502/-Users-zpyoung--workday-copy-home-quirky-workspaces-workday-digest-web-wrk2-10-day-line-web/4251e924-148d-4c54-b39c-568142d818ab/scratchpad',
  'cp $S/svc-example-digest.json src/test/example-digest.json; cp $S/svc-example-week.json src/test/example-week.json',
  'pnpm lint && pnpm typecheck && pnpm test 2>&1 | grep -E "Test Files|Tests " ; pnpm build 2>&1 | tail -2',
  'rm $S/{day,week,narrow}.png',
  'python3 $S/stub.py src/test/example-digest.json >/dev/null 2>&1 & STUB=$!',
  'DIGEST_SERVICE_URL=http://127.0.0.1:8931 node_modules/.bin/vite preview --port 5931 --strictPort >$S/vite.log 2>&1 & VITE=$!',
  'sleep 2',
  'C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"',
  'shot() { "$C" --headless=new --disable-gpu --user-data-dir=$S/c-$1 --no-first-run --window-size=$2,800 --virtual-time-budget=8000 --screenshot=$S/$1.png "$3" >/dev/null 2>&1 & P=$!; for i in $(seq 30); do [ -s $S/$1.png ] && break; sleep 1; done; sleep 1; kill $P 2>/dev/null; }',
  'shot day 1000 http://localhost:5931/',
  'shot week 1000 "http://localhost:5931/?week=2026-12-21"',
  'shot narrow 500 "http://localhost:5931/?week=2026-12-21"',
  'kill $STUB $VITE; ls $S/*.png'
]

/** Includes the reported screenshot-removal script and explicit multiline counterexamples. */
export const CLAUDE_BASH_MULTILINE_PERMISSION_SCREENS = [
  {
    name: 'reported screenshot-removal script',
    command: screenshotCommandLines.join('\n'),
    tail: [
      ' Bash command',
      ' Copy service examples, run checks, retake screenshots',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' │ S=/private/tmp/claude-502/-Users-zpyoung--workday-copy-home-quirky-workspaces-workday-digest-web-wr',
      ' │ k2-10-day-line-web/4251e924-148d-4c54-b39c-568142d818ab/scratchpad',
      ' │ cp $S/svc-example-digest.json src/test/example-digest.json; cp $S/svc-example-week.json',
      ' │  src/test/example-week.json',
      ' │ pnpm lint && pnpm typecheck && pnpm test 2>&1 | grep -E "Test Files|Tests " ; pnpm build 2>&1 |',
      ' │ tail -2',
      ' │ rm $S/{day,week,narrow}.png',
      ' │ python3 $S/stub.py src/test/example-digest.json >/dev/null 2>&1 & STUB=$!',
      ' │ DIGEST_SERVICE_URL=http://127.0.0.1:8931 node_modules/.bin/vite preview --port 5931 --strictPort',
      ' │  >$S/vite.log 2>&1 & VITE=$!',
      ' │ sleep 2',
      ' │ C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"',
      ' │ shot() { "$C" --headless=new --disable-gpu --user-data-dir=$S/c-$1 --no-first-run',
      ' │  --window-size=$2,800 --virtual-time-budget=8000 --screenshot=$S/$1.png "$3" >/dev/null 2>&1 &',
      ' │  P=$!; for i in $(seq 30); do [ -s $S/$1.png ] && break; sleep 1; done; sleep 1; kill $P',
      ' │  2>/dev/null; }',
      ' │ shot day 1000 http://localhost:5931/',
      ' │ shot week 1000 "http://localhost:5931/?week=2026-12-21"',
      ' │ shot narrow 500 "http://localhost:5931/?week=2026-12-21"',
      ' │ kill $STUB $VITE; ls $S/*.png',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' │ Dangerous rm operation on possibly-empty variable path: $S/{day,week,narrow}.png in `rm',
      ' │ $S/{day,week,narrow}.png` (rewrite it as ${S:?}/{day,week,narrow}.png or use a literal path)',
      ' ⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended',
      ' session',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
  },
  {
    name: 'two shell commands on hard lines',
    command: 'cd /tmp\nls',
    tail: [
      ' Bash command',
      ' Run shell command',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' │ cd /tmp',
      ' │ ls',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
  },
  {
    name: 'commit heredoc with a blank line',
    command: `git commit -m "$(cat <<'EOF'
Needs you says Claude is asking me a question, but not what

I expected to see what it wanted and press Yes or No right there
EOF
)"`,
    tail: [
      ' Bash command',
      ' Run shell command',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ` │ git commit -m "$(cat <<'EOF'`,
      ' │ Needs you says Claude is asking me a question, but not what',
      '',
      ' │ I expected to see what it wanted and press Yes or No right there',
      ' │ EOF',
      ' │ )"',
      ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ]
  }
]

export const CLAUDE_BASH_REMOVAL_WARNING_SCREEN = {
  command: 'rm "$S"/day.png',
  tail: [
    ' Bash command',
    ' Remove screenshot',
    ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
    ' │ rm "$S"/day.png',
    ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
    " │ Claude Code can't be sure it read this command the way the shell will, so it can't rule out",
    " │ a dangerous removal. Read the command, and don't go ahead if you can't tell what it does.",
    ' ⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended',
    ' session',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No',
    ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
  ]
}

/** Reflows the reported timeout notice at the pane widths that refused an answer. */
export const CLAUDE_BASH_TIMEOUT_PERMISSION_SCREENS = [
  [
    ' ⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an unattended session'
  ],
  [
    ' ⚠ Claude Code will automatically block this request in 1:32, to avoid holding up an',
    ' unattended session'
  ],
  [
    ' ⚠ Claude Code will automatically block this request in 1:32,',
    ' to avoid holding up an unattended',
    ' session'
  ]
].map((notice) => ({
  name: `removal warning with ${notice.length} timeout notice lines`,
  command: CLAUDE_BASH_REMOVAL_WARNING_SCREEN.command,
  tail: CLAUDE_BASH_REMOVAL_WARNING_SCREEN.tail.flatMap((line) => {
    if (line.includes('Claude Code will automatically block this request')) {
      return notice
    }
    return line.trim() === 'session' ? [] : [line]
  })
}))
