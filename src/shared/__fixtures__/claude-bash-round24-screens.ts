export const CLAUDE_BASH_ROUND24_SCRIPT = `python3 - <<'EOF'
import os, subprocess

out = subprocess.run(["git", "worktree", "list", "--porcelain"], capture_output=True, text=True, check=True).stdout
paths = [l[9:] for l in out.splitlines() if l.startswith("worktree ")]
seen = set()

def measure(root):
    total = nm = 0
    errors = []
    for d, dirs, files in os.walk(root, onerror=errors.append):
        inside = "node_modules" in os.path.relpath(d, root).split(os.sep)
        for name in [""] + files + [x for x in dirs if os.path.islink(os.path.join(d, x))]:
            try:
                st = os.lstat(os.path.join(d, name) if name else d)
            except OSError as e:
                errors.append(e)
                continue
            key = (st.st_dev, st.st_ino)
            if key in seen:
                continue
            seen.add(key)
            size = st.st_blocks * 512
            total += size
            if inside:
                nm += size
    return total, nm, len(errors)

mb = lambda b: f"{b / 1024**2:,.1f} MB"
tt = tn = 0
for p in paths:
    if not os.path.isdir(p):
        print(p, "MISSING")
        continue
    nested = [q for q in paths if q != p and q.startswith(p + os.sep)]
    t, n, e = measure(p)
    tt += t
    tn += n
    print(p, mb(t), mb(n), f"errors={e}", f"nested={nested}" if nested else "", sep=" | ")
print("TOTAL", mb(tt), mb(tn), sep=" | ")
EOF`

export const CLAUDE_BASH_ROUND24_WARNING =
  'This sed command may write files or run commands, and Claude Code could not check it'

export const CLAUDE_BASH_ROUND24_SCREENS = [
  {
    name: 'clipped-worktree-script',
    command: CLAUDE_BASH_ROUND24_SCRIPT,
    tail: [
      ' Bash command',
      ' Count remaining worktrees and their disk usage',
      ` ${'╌'.repeat(100)}`,
      ...CLAUDE_BASH_ROUND24_SCRIPT.split('\n')
        .slice(-3)
        .map((line) => ` │ ${line}`),
      ` ${'╌'.repeat(100)}`,
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and don’t ask again',
      '   3. Yes, and switch to auto mode',
      '   4. No',
      ' ↑ 30 more lines',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ],
    warning: null,
    clipped: true
  },
  {
    name: 'visible-sed-warning',
    command: String.raw`git worktree list --porcelain | sed -n 's/^worktree //p' | wc -l
git worktree list --porcelain | sed -n 's/^worktree //p' | tr '\n' '\0' | xargs -0 du -sck | tail -1`,
    tail: [
      ' Bash command',
      ' Count remaining worktrees and total their disk usage',
      ` ${'╌'.repeat(100)}`,
      " │ git worktree list --porcelain | sed -n 's/^worktree //p' | wc -l",
      String.raw` │ git worktree list --porcelain | sed -n 's/^worktree //p' | tr '\n' '\0' | xargs -0 du -sck | tail -1`,
      ` ${'╌'.repeat(100)}`,
      ` │ ${CLAUDE_BASH_ROUND24_WARNING}`,
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and don’t ask again for: xargs -0 du -sck',
      '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
      '   4. No',
      ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'
    ],
    warning: CLAUDE_BASH_ROUND24_WARNING,
    clipped: false
  }
]
