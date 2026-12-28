# Contributing to Quirky

Quirky is a personal project, and changes come from its owner. This file records the working rules.

## Setup

Install Node 24, pnpm, and the Bun version in [`config/.bun-version`](../config/.bun-version).

```bash
pnpm install
pnpm dev
```

Set `QUIRKY_DEV_MAIN_SOURCEMAPS=0` before `pnpm dev` to cut main-process rebuild cost when you don't
need its source maps.

`pnpm dev` serves the renderer with Vite's bundled dev mode: a few bundled chunks instead of
thousands of module requests, so the first render and full reloads are faster. While a rebuild is
pending, a newly opened pop-out or space window may briefly get placeholder HTML. If the renderer
misbehaves, set `QUIRKY_DEV_BUNDLED=0` and report it. The dev server also caps Rolldown at 4 threads
and returns freed memory right away, so several worktrees can run `pnpm dev` at once.

### Dev profiles and parallel instances

`pnpm dev` in a linked Git worktree uses its own userData profile, renderer port, and remote
debugging (CDP) port, so dev instances in different worktrees run side by side. The main checkout
keeps the shared `quirky-dev` profile. Ports are derived from the worktree path and move to the next
free port when taken: renderer ports start at 15200 and CDP ports at 9333.

On startup the runner prints one stdout line and writes the same JSON to `out/dev-instance.json`:

```text
QUIRKY_DEV_INSTANCE {"userData":".../quirky-dev-wt/1d3830d4d3","profile":"worktree","rendererPort":15339,"rendererUrl":"http://localhost:15339","cdpPort":9513,"cdpUrl":"http://127.0.0.1:9513","repoRoot":"...","runnerPid":4242}
```

| Option                                                                    | Effect                                                     |
| ------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `pnpm dev --shared-profile` or `QUIRKY_DEV_PROFILE=shared`                | Use the shared `quirky-dev` profile                        |
| `pnpm dev --worktree-profile` or `QUIRKY_DEV_PROFILE=worktree`            | Use a per-worktree profile, including in the main checkout |
| `QUIRKY_DEV_USER_DATA_PATH=<dir>`                                         | Use an explicit profile directory                          |
| `REMOTE_DEBUGGING_PORT=<port>`, `QUIRKY_DEV_RENDERER_PORT=<port>`         | Pin a port                                                 |
| `pnpm dev --seed-profile[=<dir>]` or `QUIRKY_DEV_SEED_PROFILE=<dir or 1>` | Seed an empty profile on first launch                      |

Per-worktree profiles live in `~/Library/Application Support/quirky-dev-wt/<hash>`, next to
`quirky-dev`. The automatic storage cleanup removes them once their worktree is gone and nothing
still runs from them. `config/scripts/quirky-dev.mjs` and the `quirky-dev` terminal wrapper target
the profile this checkout's `pnpm dev` used.

Seeding copies a slim set of state from another profile: projects, workspaces, settings, and SSH
targets. Terminal sessions, PTY leases, automations, caches, logs, and lock files are not copied,
and the source profile is only read. The default source is `quirky-dev`, or the installed app's
profile when `quirky-dev` is empty.

```bash
pnpm dev:seed-profile [--from=<profile dir>] [--to=<profile dir>] [--reset]
pnpm dev:fresh [--keep] [--seed-from[=<profile dir>]]   # temporary profile, removed on exit
```

## Rules

- Quirky supports macOS only. Don't add Windows or Linux code paths.
- Work must hold up against local repositories, remote servers, and SSH worktrees.
- Keep generic behavior provider-neutral; guard integration-specific logic behind explicit checks.
- Start UI changes with the [design plan and Storybook gallery](../docs/STYLEGUIDE.md#ui-review). Implementing agents must get a fresh AI review of the screenshots and report the findings. No second GitHub account or approval is required.
- Project-owned type declarations go in `.ts` files. Keep `.d.ts` for ambient shims.
- Use a descriptive branch name such as `fix/ctrl-backspace-delete-word`.
- Follow [`AGENTS.md`](../AGENTS.md) for tests and typechecking.

## Pull requests

Follow [`pull_request_template.md`](./pull_request_template.md). Add tests that would catch a
regression for behavior changes and bug fixes, and attach before and after screenshots for UI
changes.

## Releases

Releases are cut from the **Cut Release** workflow
([`release-cut.yml`](./workflows/release-cut.yml)) and published to `zpyoung/quirky`. The `release`
skill in [`.claude/skills/release/SKILL.md`](../.claude/skills/release/SKILL.md) covers the steps.
Don't include version bumps in a normal change.
