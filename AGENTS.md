# Useful Commands

- **Pre-handoff gate**: `pnpm check:changed` runs format, lint, ratchets and the affected typechecks against the origin/main merge base and prints only failures; it lists the direct tests as one-file commands and runs them only with `--tests`
- **Typecheck**: `pnpm tc` (or `tc:node` / `tc:cli` / `tc:web`)
- **Test**: see [Running Tests](#running-tests) — run one file at a time; the full suite runs on GitHub Actions
- **Lint**: `oxlint`, or `pnpm run check:code-quality:changed` for changed files (full `pnpm lint` is slow); format with `pnpm format`
- **Design system**: `pnpm run lint:design-system` for the full renderer report (not a gate); the changed-lines gate above is what CI enforces

# Design System

All UI work — layout, color, typography, spacing, component selection, UX behavior — must follow [`docs/STYLEGUIDE.md`](./docs/STYLEGUIDE.md). Use the tokens defined in `src/renderer/src/assets/main.css` (the canonical source) and the shadcn primitives in `src/renderer/src/components/ui/`. Don't invent new color values, font sizes, or shadow tiers when a documented one already covers the role. When STYLEGUIDE.md is silent, follow the resolution order in its final section.

# Electron UI Validation

Always run tests and agent-launched apps in the background with `QUIRKY_BACKGROUND_LAUNCH=1`.
Never steal monitor focus or reveal test windows: no `show()`, `showInactive()`, `bringToFront()`,
`app.focus()`, or OS activation. Use CDP screenshots of hidden renderers. Keep native-focus and visible-window tests paused on the user's desktop; run them on an isolated display or CI.
Rebuild modified launch-policy code before running an app; stale build wrappers are not safe.

Use the `$electron` skill and Playwright CDP for rendered Quirky UI checks. Do not use computer-use for Quirky UI validation.

# Code Style

## Reuse Before Reimplementing

Before writing new logic at any scale — a function, component, IPC channel, state store, or whole subsystem/flow — check whether an existing implementation already does the job. Extend or generalize it instead of building a parallel version.

## Avoid Comments

- Only use when code does not describe
- BE CONCISE. 1 LINE if possible (why not how)

## File and Module Naming

Never use vague names like `helpers`, `utils`, `common`, `misc`, or `shared-stuff` for files, folders, or modules. They carry zero info and tend to become dumping grounds. Name files after what they _actually_ contain — prefer the concrete domain concept (e.g. `tab-group-state.ts`, `terminal-orphan-cleanup.ts`) over the generic role (`tabs-helpers.ts`, `terminal-utils.ts`). If you find yourself reaching for `helpers`, the file probably has more than one responsibility and should be split, or there's a better name hiding in the code that describes what the functions operate on.

## Type Assertions: Prefer Checked Types

Avoid type assertions except `as const`. Unavoidable casts need a line-specific `SAFETY:` explanation:

# First Class Citizens

Every change must consider these areas:

## macOS Only

Quirky supports macOS only. Don't add Windows or Linux code paths, and don't add platform branches for them. Guard macOS-specific behavior in the code that owns it, and use the existing process wrappers.

## Remote Use Case

Support remote execution as well as local. Clients and servers update independently; preserve compatibility across mixed versions.

## Mobile

Any feature should be considered for parity on mobile

## Folder Workspaces

All changes must consider folder workspaces as well as git worktrees. Don't assume every workspace is a git worktree.

# Git / GitHub

If changing code around `git`, `gh`, source-control, or review behavior read [`docs/reference/git-workflow.md`](./docs/reference/git-workflow.md).

# Tests

Avoid adding low-value tests. These might be fine for development but offer low value when checked in. [Anti-patterns](./docs/reference/test-antipatterns.md)

## Running Tests

Run one test file locally, after `pnpm run build:packages`:

```sh
QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts <file>
```

Never run the full suite on the Mac. It runs on GitHub Actions, and only for a PR marked ready: a draft PR skips every check, so run `gh pr ready <number>` when you want results. Read the result with `gh pr checks <number> --watch`. Run `unset GITHUB_TOKEN` before pushing, because the shell's token can't push.

## Typechecking: Scope It to What You Changed

Never run `pnpm typecheck` (all projects) on this machine. Local typechecks use incremental tsrs on
Apple Silicon (Bun on Intel Macs) and size their checker threads from the 1-minute load average when
they start (`QUIRKY_TYPECHECK_CHECKERS=<n>` pins it). That bound is per run: runs started together in
other worktrees all see the same idle cores, and with a floor of two checkers and up to 7 GiB of heap
for the node project they still saturate the machine. The full sweep belongs to the `typecheck` job
in [`.github/workflows/pr.yml`](./.github/workflows/pr.yml), which uses Bun. Each worktree keeps its
own cache in `.cache/typecheck/`; delete it to force a fresh check.

Locally, run only the project that owns the files you touched:

| Changed path                                                    | Command               |
| --------------------------------------------------------------- | --------------------- |
| `src/main/**`, `src/preload/**`, `src/relay/**`, `src/types/**` | `pnpm typecheck:node` |
| `src/renderer/**`                                               | `pnpm typecheck:web`  |
| `src/cli/**`                                                    | `pnpm typecheck:cli`  |
| `tests/**`                                                      | `pnpm typecheck:e2e`  |

`src/shared/**` is included by the node, web, and cli projects alike, and the cli project also pulls
in a fixed list of `src/main` modules named in `config/tsconfig.cli.json`. When a change spans more
than one project, run them one after another, never concurrently.

For a single file, prefer a resident TypeScript language server over spawning `tsc` at all; it
answers from a graph that is already loaded. Claude Code and opencode sessions in this repo get one
from the repo-local `quirky-typescript` plugin, which runs this repo's own TypeScript 7 server
(`config/scripts/agent-typescript-lsp.mjs`), so its diagnostics arrive after each edit; use the LSP
tool for hover, definitions and references. `tsc --noEmit <file>` is not a substitute, because it
drops the project's `paths` aliases and JSX settings and reports errors that do not exist.

# Typed Observations: Quirky Issues

Before you finish a task, file what you noticed but did not fix. When you notice something you
cannot act on in this session, do NOT bury it in prose with phrases like "pre-existing", "out of
scope", "future work", or "skipped for brevity". File it as a Quirky issue, which is keyed to the
project, so issues survive worktree deletion and stay visible from sibling worktrees of this repo.

```sh
quirky issue create --kind bug|task|test_gap|idea --title <t> \
                    [--location <path:line>] [--description <d>] \
                    [--priority urgent|high|medium|low|none] [--label <l>]
quirky issue list    --status todo,in_progress --kind bug --json
quirky issue show    QRK-12 --json
quirky issue update  QRK-12 --status done|canceled [--cancel-reason already_fixed] --json
quirky issue comment QRK-12 --body <text>
quirky issue triage  --json
quirky issue decision create --title <t> --context <c> --decision <d> --consequences <q>
```

If `issue create` exits 5 with matches, the filing looks like an existing issue: comment on it
with `quirky issue comment <id> --body <text>`, or re-run with `--not-duplicate` when it really
is different. `--if-revision` takes the revision from `show`; a stale value returns `conflict`.
The `quirky-issues` skill has the full guide, and `quirky ledger ...` commands still work.

Issues are the only surface, and they win on any disagreement. BUGS.md, DEFERRED.md,
TEST_BACKLOG.md, proposals.md and docs/adr/ are legacy — read them for history, never append to
them. BUGS.md and DEFERRED.md were migrated; TEST_BACKLOG.md was not, so its entries live only in
markdown until someone files them. The `quirk:typed-artifacts` skill and the `/quirk:artifacts:*`
commands still write markdown; do not use them.
