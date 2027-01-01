# Useful Commands

- **Format**: `./node_modules/.bin/oxfmt <files>` after dependencies are installed (from `mobile/`, use its own installed binary). Invoking the binary directly avoids pnpm installing dependencies or running lifecycle scripts. Commit with `git commit --no-verify`, because the pre-commit hook runs oxlint.
- **Checks**: CI verifies changes. Use only the scoped local lint and typecheck commands below.
- **Type feedback**: Use `pnpm typecheck:files -- <changed-file> ...` or CI; the optional language server also reports diagnostics while you edit.

# Design System

All UI work — layout, color, typography, spacing, component selection, UX behavior — must follow [`docs/STYLEGUIDE.md`](./docs/STYLEGUIDE.md). Use the tokens defined in `src/renderer/src/assets/main.css` (the canonical source) and the shadcn primitives in `src/renderer/src/components/ui/`. Don't invent new color values, font sizes, or shadow tiers when a documented one already covers the role. When STYLEGUIDE.md is silent, follow the resolution order in its final section.

Before implementing UI, follow [UI review](docs/STYLEGUIDE.md#ui-review). Identify the closest
sibling and reuse its controls. Commit the design plan first for nontrivial changes, including a
mockup for new screens and redesigns. Include mobile, remote latency and folder workspaces where
they apply. Implementing agents must send the rendered evidence to a fresh, vision-capable AI
reviewer that did not implement the change. Give it the screenshots and rubric before any diff or
rationale. Report findings, fixes and remaining concerns in the PR. Never substitute self-review.

# Electron UI Validation

Don't launch Quirky, `pnpm dev` or UI tests on this Mac. For a rendered UI check, dispatch the e2e
workflow on your branch with the spec files that cover the change, then watch the run:

```sh
gh workflow run e2e.yml -R zpyoung/quirky --ref your-branch -f ref=your-branch \
  -f test_files="$(pnpm --silent ui:specs)"
gh run watch -R zpyoung/quirky <run id>
```

Put every spec for one commit in a single dispatch; long lists split across runners and share one
build. To sample a flaky spec, set `-f repeat_each=5` instead of dispatching again: a request
identical to one that is running or passed stops with a link to it. A full suite takes about 550
runner minutes, so after one fails, send only its failed specs until they pass, then one full suite.

Use `-f rerun_of=<run id>` without `test_files` to repeat specs and hosts that lack a pass in a
finished manual run. It keeps the tested commit by default. A different `ref`, or missing full-suite
shard assignments, repeats the original request instead. A rerun never counts as a full-suite pass.
Use `--ref <workflow-branch>` with `gh workflow run` to use that branch's workflow definition;
`-f ref=<test-ref>` selects the source to test.

Tests and app code must never steal focus or reveal windows: no `show()`, `showInactive()`,
`bringToFront()`, `app.focus()`, or OS activation. Check hidden renderers through CDP screenshots
(the `$electron` skill and Playwright CDP), never computer-use.

For rendered changes, record the tested source SHA, passing Actions run ID, spec paths, and
screenshot artifact names in [`config/ui-scoreboard.json`](config/ui-scoreboard.json).
Use the plan filename as the entry ID and `pnpm --silent ui:specs --surfaces` for the covered paths.
Capture shared controls in Storybook's Controls → Gallery. Only edit the scoreboard after capture.
The required PR check verifies the run, attached captures,
interaction cases and expected visual changes. Recapture when the product, capture inputs or
plan change. The AI review is an agent responsibility, not a GitHub approval or paid CI step.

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

## Checks Run on GitHub Actions

Run tests, standalone builds, `pnpm dev`, and app launches in CI, not on this Mac. CI also verifies every change before merge.

On this Mac, `pnpm lint:files -- <changed-file> ...` and `pnpm typecheck:files -- <changed-file> ...`
are the only checks that may run without the shared lock. List the files directly. Do not pass
directories, globs or flags, or use raw `tsrs`, `tsc` or `oxlint` commands.

Use the package scripts for folder or project checks. They take one non-blocking lock shared across
all local checkouts. If the lock is busy, use CI; do not retry, remove the lock file or bypass it.
Keep benchmarks and `pnpm check:changed` in CI. The latter can build packages and run tests.

For CI verification:

1. Format the files you changed with oxfmt and commit with `git commit --no-verify`.
2. `unset GITHUB_TOKEN`, because the shell's token can't push, then push.
3. Keep the PR open and marked ready. A draft PR skips every check, so run
   `gh pr ready <number> -R zpyoung/quirky`.
4. Read results with `gh pr checks <number> -R zpyoung/quirky --watch`, and a failed job's log with
   `gh run view --job <id> -R zpyoung/quirky --log-failed`.

Batch your changes so each push is worth a CI run. The `typecheck` job in
[`.github/workflows/pr.yml`](./.github/workflows/pr.yml) checks every project.

## Type feedback

File checks report diagnostics for those files only. Use the project check or CI to catch errors
in other files that import them. Passing filenames directly to `tsrs` skips the project configuration.

For type feedback while you edit, opt in to the repo-local `quirky-typescript` language server
(`config/scripts/agent-typescript-lsp.mjs`, this repo's own TypeScript 7 server). It's off by default
because each session holds about 1.3 GB while it runs. To turn it on for Claude Code on one machine,
add this to `.claude/settings.local.json`:

```json
{ "enabledPlugins": { "quirky-typescript@quirky-agent-plugins": true } }
```

The server releases memory and file watches after 10 idle minutes. It restarts on demand and
restores open documents. Set `QUIRKY_TYPESCRIPT_LSP_IDLE_MINUTES=0` to keep it running.

Diagnostics then arrive after each edit, and the LSP tool answers hover, definitions and references.
For opencode, add an `lsp` entry named `quirky-typescript` that runs
`node config/scripts/agent-typescript-lsp.mjs` for `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`,
`.mjs` and `.cjs` files to an opencode config you load for this repo.

# Typed Observations: Quirky Issues

Before you finish a task, file what you noticed but did not fix. When you notice something you
cannot act on in this session, do NOT bury it in prose with phrases like "pre-existing", "out of
scope", "future work", or "skipped for brevity". File it as a Quirky issue, which is keyed to the
project, so issues survive worktree deletion and stay visible from sibling worktrees of this repo.

Use the Issues plugin on the owning host. Set `PROJECT` to the explicitly granted
project or folder key for this checkout. Discover the installed release's agent
instructions and input schemas before filing.

```sh
quirky plugin tools quirky.issues --project "$PROJECT" --json
quirky plugin call quirky.issues list --project "$PROJECT" --input '{"text":"selection lost"}' --json
quirky plugin call quirky.issues create --project "$PROJECT" --input '{"kind":"bug","title":"Selection lost after reconnect"}' --json
quirky plugin call quirky.issues show --project "$PROJECT" --input '{"id":"QRK-12"}' --json
quirky plugin call quirky.issues comment --project "$PROJECT" --input '{"id":"QRK-12","body":"Also happens on reconnect"}' --json
quirky plugin call quirky.issues triage --project "$PROJECT" --json
```

If `value.kind` is `duplicates`, inspect the matches and comment on the existing issue.
Set `notDuplicate` only after confirming a distinct problem. Use the current revision
from `show` as `ifRevision` when updating. Refresh on a conflict. The same tools and
instructions are available via `quirky plugin mcp quirky.issues --project "$PROJECT"`.
If the plugin or project grant is unavailable, report the failed operation. Do not file
in a different project or write directly to either database.

Issues are the only surface, and they win on any disagreement. BUGS.md, DEFERRED.md,
TEST_BACKLOG.md, proposals.md and docs/adr/ are legacy — read them for history, never append to
them. BUGS.md and DEFERRED.md were migrated; TEST_BACKLOG.md was not, so its entries live only in
markdown until someone files them. The `quirk:typed-artifacts` skill and the `/quirk:artifacts:*`
commands still write markdown; do not use them.

# Storybook

- Before editing UI, use `component-docs` to find reusable components and existing stories.
  Use `write-stories` to add or update coverage. Both skills live in `.agents/skills/`;
  `.claude/skills/` links to them.
- Render production components with typed host fixtures rather than recreating the UI.
  Maintain named stories and required route inventories for applicable user-visible states:
  loading, empty, error, permission restrictions, offline, responsive layouts, and folder workspaces.
- Tag design-only stories `prototype`; they don't count toward coverage. Document any justified
  coverage gap with the exact repo-relative path and the reason.
- Include affected stories in the PR review. If existing stories already cover the change, leave
  their files unchanged.
- Run Storybook commands from the repo root with `pnpm exec storybook` and
  `--config-dir config/storybook` where supported.
- Repository rules override skill instructions. Run tests, builds and rendered UI checks in
  CI only. Don't start a local Storybook server or publish Storybook automatically.
