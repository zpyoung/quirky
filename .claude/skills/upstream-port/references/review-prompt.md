# Review prompt

Every port PR gets a read-only Sonnet review before it merges. Start it with the Agent tool (`model: sonnet`, background), filling in the brackets. One reviewer can cover several small related PRs; split a PR over about 10,000 lines by area.

```text
Read-only security and data-loss review of PR #<n> on <repo>, "<title>" (+<add> -<del>, head <sha>, base main).
Lane brief: <run>/port-<lane>.md. Earlier reviews in <run>/: <related review files>. Known gaps not to re-report: <issue ids>.
Get the diff with `gh pr diff <n> -R <repo>`. For surrounding code, from <coordinator worktree> run `git fetch -q origin pull/<n>/head:refs/review/<n>` then `git show refs/review/<n>:<path>`.
If several PRs are listed, check containment first (`git log --no-merges --oneline refs/review/A --not origin/main refs/review/B` empty means A is inside B) and review each commit once.
Skip tests, locales and styling. Do NOT run tests, typechecks, lint, builds or language servers.

Merge policy: only security or data-loss findings block. Focus:
<area checklist from below>

Write findings to <run>/review-<n>.md: first line "Verdict: merge|block" (one line per PR if several), then "Head: <sha you reviewed>" (one per PR), then "Blocking" (file:line plus a concrete failure scenario) and "Non-blocking" (one line each, file:line). Final reply: verdict plus blocking items, under 150 words.
```

## Area checklists

Paste the ones that match the PR.

- **Agents and chat engines:** fixed argv and no shell, so no injection; default mode Ask; a phone or remote switch or launch never reaches full access; inherited provider tokens and approval-bypass env vars are scrubbed; approval-bypass slash commands are withheld (cite the provider's docs); malformed provider output can't corrupt a transcript.
- **Phone and remote callers:** each new RPC method is on the allowlist with the right scope and checks workspace ownership; it's gated on a host capability so older peers neither break nor misread it; destructive actions need a confirmed, single-use, revalidated request.
- **Credentials and accounts:** stored only in the keychain or protected stores (0600); never in logs, transcripts, renderer broadcasts, phones or remote hosts; switching or removing one account never touches another.
- **Storage and migrations:** old data is kept until the new write is confirmed; a crash mid-migration and a downgrade both lose nothing; nothing resets on parse failure.
- **Daemon, PTY and relay:** a running terminal, agent or kept chat is never killed and never loses output across handover, update or downgrade; protocol versions stay attachable; socket and token files are 0600 or 0700.
- **Browser, webviews and extensions:** sandbox, contextIsolation and nodeIntegration are unchanged; IPC handlers check the sender; signatures are verified; unpacking can't traverse paths; extensions can't reach Quirky's own pages or other partitions.
- **Files and git:** no path traversal or symlink escape; no discarding uncommitted work without the desktop's confirmation; folder workspaces that aren't git repos are handled.
