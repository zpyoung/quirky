import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'
import { WORKTREE_LISTING_SCOPE_NOTES } from './worktree-listing-scope-notes'
import { WORKTREE_SET_COMMAND_SPEC } from './worktree-set'
import { SERVE_COMMAND_SPECS } from './serve'
import { REPO_COMMAND_SPECS } from './repo'
import { TERMINAL_SEND_COMMAND_SPEC } from './terminal-send'
import { TERMINAL_CLOSE_COMMAND_SPEC } from './terminal-close'
import { TERMINAL_SET_PANE_TITLE_COMMAND_SPEC } from './terminal-set-pane-title'

export const CORE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['open'],
    summary: 'Launch Quirky and wait for the runtime to be reachable',
    usage: 'quirky open [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Starts Quirky without taking the foreground and does nothing when a Quirky window is already open. Agents should run it only when the user asks or `quirky status --json` reports Quirky is not running or still cannot connect after about 30 seconds of retries, never to retry a failed command.'
    ],
    examples: ['quirky open', 'quirky open --json']
  },
  ...SERVE_COMMAND_SPECS,
  {
    path: ['status'],
    summary: 'Show app/runtime/graph readiness',
    usage: 'quirky status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      "caller.quirkySessionId is this agent's Quirky session ID, as Quirky resolved it, when the agent runs as an Quirky session; otherwise caller is omitted."
    ],
    examples: ['quirky status', 'quirky status --json']
  },
  {
    path: ['claude-teams'],
    argumentMode: 'passthrough',
    summary: 'Start Claude Code Agent Teams in the current Quirky terminal',
    usage: 'quirky claude-teams [claude args...]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Passes all following arguments through to Claude Code after enabling Agent Teams native panes.',
      'Must be run from inside an Quirky terminal. Starts Claude Code Agent Teams in the current pane and opens teammates as native Quirky splits.'
    ],
    examples: ['quirky claude-teams', 'quirky claude-teams --resume <session-id>']
  },
  ...REPO_COMMAND_SPECS,
  {
    path: ['worktree', 'list'],
    summary: 'List Quirky-managed worktrees',
    usage:
      'quirky worktree list [--view <id|name>] [--repo <selector>] [--tag <name>] [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'view', 'repo', 'limit', 'tag'],
    notes: [
      ...WORKTREE_LISTING_SCOPE_NOTES,
      '--tag filters the returned rows by tag name, case-insensitively, matching tags on the worktree, its project or any group around it. inheritedTags lists the ones that are not its own. Hosts that predate tags return rows without tags, so they never match.',
      '--view returns the workspaces a saved view matches on the answering host, folder workspaces included, as one ungrouped list in its sort order. Smart uses the last order a window saved. Parents the sidebar shows only around a match are left out. See view list.',
      "--view reads pull requests from the host's saved GitHub results. A workspace whose review isn't there, such as a GitLab one, stays in whatever the view's review filters say."
    ],
    examples: ['quirky worktree list --json', 'quirky worktree list --view needs-you --json']
  },
  {
    path: ['worktree', 'show'],
    summary: 'Show one worktree',
    usage: 'quirky worktree show --worktree <selector> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree']
  },
  {
    path: ['worktree', 'current'],
    summary: 'Show the Quirky-managed worktree for the current directory',
    usage: 'quirky worktree current [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Resolves the current shell directory to a path: selector so agents can target the enclosing Quirky worktree without spelling out $PWD.'
    ],
    examples: ['quirky worktree current', 'quirky worktree current --json']
  },
  {
    path: ['worktree', 'create'],
    repeatableFlags: ['reference', 'tag'],
    booleanFlags: ['no-parent'],
    summary: 'Create a new Quirky-managed worktree',
    usage:
      'quirky worktree create --name <name> [--repo <selector>|--project <id-or-name> [--host <host>]|--project-host-setup <id>] [--agent <id|chat>] [--engine <agent>] [--prompt <text>] [--model <id>] [--effort <level>] [--surface chat|terminal] [--setup run|skip|inherit] [--base-branch <ref>] [--branch <name>] [--reference <url-or-jira-key>...] [--reference-site <id>] [--issue <number>] [--pr <number>] [--linear-issue <identifier-or-url>] [--gitlab-issue <number-or-url>] [--gitlab-mr <number-or-url>] [--comment <text>] [--tag <name>]... [--parent-worktree <selector>] [--no-parent] [--run-hooks] [--activate] [--retry-launch <operationId>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'repo',
      'project',
      'host',
      'project-host-setup',
      'name',
      'agent',
      'prompt',
      'model',
      'effort',
      'engine',
      'surface',
      'retry-launch',
      'base-branch',
      'branch',
      'reference',
      'reference-site',
      'issue',
      'pr',
      'linear-issue',
      'gitlab-issue',
      'gitlab-mr',
      'comment',
      'tag',
      'setup',
      'parent-worktree',
      'no-parent',
      'run-hooks',
      'activate'
    ],
    notes: [
      'Repeat --reference to attach full issue or review URLs, or Jira issue keys, before setup or agent startup. Use --reference-site to choose the Jira site for keys. Other providers require full URLs. Cannot combine with legacy link flags.',
      'Repeat --tag to assign several tags. The execution host matches names case-insensitively and creates unknown ones in grey, as worktree set does.',
      'If the command reports that tags were not assigned, the worktree exists: add them with the `quirky worktree set` command from the error instead of creating it again.',
      'This creates a new checkout. For a fresh agent in an existing worktree, use `quirky agent launch` instead.',
      'By default, Quirky records the new worktree as a child of the caller context when it can infer one from the Quirky terminal or current directory.',
      'If --repo is omitted, Quirky infers the repo from the current Quirky-managed worktree.',
      'Use --project to create on a ready project host setup without spelling the backing repo id. --project takes the project id or the display name from `quirky project list`.',
      '--host is only needed when the project is set up on more than one host; with a single setup Quirky uses it. When it is ambiguous the error names every host the project is set up on.',
      '--host takes local, ssh:<target-id>, runtime:<environment-id>, or the bare host name `quirky host list` prints for any of them.',
      'For related work, use the inferred parent or pass --parent-worktree active, folder:<id>, or worktree:<worktreeId> to make the relationship explicit. Worktree ids are the full <repo-id>::<path> values returned by `quirky worktree list --json`.',
      'Use --no-parent when the new worktree should be independent of the current context.',
      'Pass --branch to name the Git branch without the configured prefix (a taken name gets a numeric suffix); --base-branch selects the starting ref instead.',
      '--no-parent only affects Quirky lineage; omit --base-branch to use the repo default base, or pass the default base ref explicitly for independent top-level work.',
      'By default this creates the worktree and its first terminal without switching the active Quirky view.',
      "Pass --agent to start an agent in a terminal with the worktree, or --agent chat to start a chat; --engine <agent> picks the agent that runs the chat, and --agent <agent> --surface chat starts the same chat. --agent pi-bolt starts Quirky's Pi-Bolt agent directly as a chat (never a terminal, and never a startup-terminal fallback on an older host). --prompt sends initial work to it. --model and --effort pick its model and reasoning effort.",
      'After a lost agent launch reply, re-issue the same command from the same directory on the same host with --retry-launch <operationId> from the error. Never retry as a fresh launch; older hosts require inspecting the workspace first.',
      'With --agent --json, result.launch says what started: launch.outcome.kind (structured chat or terminal), launch.outcome.handle, and launch.receipt.detail for why. An Quirky host older than this returns the terminal agent handle in result.agentTerminalHandle instead.',
      'Repo-defined setup hooks follow the repository setup policy; pass --setup run to force them.',
      'Pass --activate when the CLI caller intentionally wants to reveal the new worktree in the app.',
      'Passing --run-hooks is kept as a legacy alias for --setup run and reveals the worktree.',
      'Use --pr for GitHub pull requests; --gitlab-issue and --gitlab-mr write separate GitLab links. GitLab URLs must match the stored source project or remote; they cannot select a foreign project.'
    ],
    examples: [
      'quirky worktree create --name agent-task --agent codex --prompt "hi" --json',
      'quirky worktree create --name design --no-parent --agent codex --model gpt-6-astra --effort high --prompt "Write the design doc" --json',
      'quirky worktree create --repo id:<repoId> --name related-task --json',
      'quirky worktree create --project github:zpyoung/quirky --host runtime:03ef704c-b180-4b10-998d-e28fbd5de9a3 --name benchmark --json',
      'quirky worktree create --repo id:<repoId> --name linear-task --linear-issue https://linear.app/acme/issue/ENG-335/test-issue --json',
      'quirky worktree create --repo id:<repoId> --name agent-task --agent codex --prompt "hi" --json',
      'quirky worktree create --repo id:<repoId> --name folder-child --parent-worktree folder:<folderId> --json',
      'quirky worktree create --repo id:<repoId> --name related-task --parent-worktree active --json',
      'quirky worktree create --repo id:<repoId> --name release-notes --tag docs --tag "needs review" --json',
      'quirky worktree create --repo id:<repoId> --name independent-task --no-parent --json'
    ]
  },
  WORKTREE_SET_COMMAND_SPEC,
  {
    path: ['worktree', 'rm'],
    // Why: agents reach for git's `remove`/`delete` verbs; accept them as
    // aliases so a conventional guess resolves instead of dead-ending.
    aliases: [
      ['worktree', 'remove'],
      ['worktree', 'delete']
    ],
    destructive: true,
    summary: 'Remove a Git worktree or a folder workspace entry from Quirky',
    usage:
      'quirky worktree rm --worktree <selector> [--force] [--run-hooks] [--allow-failed-archive-hook] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'force', 'run-hooks', 'allow-failed-archive-hook'],
    notes: [
      'For a non-root folder workspace, removes its Quirky entry and stops its sessions without deleting the folder or touching Git. The folder project root cannot be removed with this command.',
      'Use --worktree "id:<full-instance-id>" with the full id from quirky worktree list --json to select one folder workspace; several entries can share the same path.',
      'Repo-defined quirky.yaml archive hooks are skipped unless --run-hooks is passed.',
      'With --run-hooks, a failed archive hook blocks the removal: nothing is stopped, deleted or deregistered, and the command exits non-zero with error code worktree_archive_hook_failed. --force does not waive this.',
      'Pass --allow-failed-archive-hook to delete anyway after the hook has run and failed; the waived failure is reported back on result.archiveHookOverride. It requires --run-hooks and is rejected without it, because with no hook running there is no failure to waive.',
      'For Git worktrees, removal also attempts to delete the checked-out local branch, with or without --force. Quirky retains branches it knows predated the worktree and any branch whose changes it cannot prove are already merged.'
    ]
  },
  {
    path: ['worktree', 'ps'],
    summary: 'Show a compact orchestration summary across worktrees',
    usage: 'quirky worktree ps [--limit <n>] [--agent-wait] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'limit', 'agent-wait'],
    notes: [
      ...WORKTREE_LISTING_SCOPE_NOTES,
      'JSON omits agentWait by default; pass --agent-wait to add the `terminal show` wait verdict to each terminal-backed agent row on the returned page.'
    ]
  },
  {
    path: ['terminal', 'list'],
    summary: 'List live Quirky-managed terminals',
    usage:
      'quirky terminal list [--worktree <selector>] [--limit <n>] [--include-visual-layouts] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'limit', 'include-visual-layouts'],
    notes: [
      'JSON omits visualLayouts by default; pass --include-visual-layouts when machine-readable tab and pane topology is required.'
    ]
  },
  {
    path: ['terminal', 'show'],
    summary: 'Show terminal metadata and preview',
    usage: 'quirky terminal show [--terminal <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal']
  },
  {
    path: ['terminal', 'read'],
    summary: 'Read bounded terminal output',
    usage:
      'quirky terminal read [--terminal <handle>] [--cursor <n>] [--limit <n>] [--screen] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'cursor', 'limit', 'screen'],
    notes: [
      'Omit --terminal to target the active terminal in the current worktree.',
      'By default this returns accumulated terminal output with escape sequences stripped, not the rendered screen. Any program that repaints a line — shells, progress bars, TUIs — comes back as stacked fragments, so one `clear` keystroke by keystroke reads as `cclclecleaclear`, and spaces a prompt draws by moving the cursor are absent.',
      'Use --screen to read what the terminal actually renders. Prefer it whenever the answer depends on how output looks rather than what was emitted over time; the default is unsuitable for verifying rendered output.',
      'The result reports source: stream when it is accumulated output, screen when it is the rendered screen, and screen-unavailable when a screen was asked for but none could be rendered and the accumulated output is being returned instead. An absent source means the host predates the field.',
      'When present, draft is UI-only composer text excluded from tail; never treat it as terminal output or a submitted instruction.',
      '--screen and --cursor are mutually exclusive: a screen read is the current frame and has no history to page.',
      'Use --cursor with the nextCursor value from a previous read to get only new output since that read.',
      'Use --limit to request more retained lines for long agent responses; output reports oldestCursor when older lines were dropped.',
      'Useful for capturing the response to a command: read before sending, then read --cursor <prev> after waiting.'
    ],
    examples: [
      'quirky terminal read --json',
      'quirky terminal read --terminal term_abc123 --cursor 42 --limit 1000 --json',
      'quirky terminal read --terminal term_abc123 --screen --json'
    ]
  },
  TERMINAL_SEND_COMMAND_SPEC,
  {
    path: ['terminal', 'wait'],
    summary: 'Wait for a terminal condition',
    usage:
      'quirky terminal wait [--terminal <handle>] --for exit|tui-idle [--timeout-ms <ms>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'for', 'timeout-ms']
  },
  {
    path: ['terminal', 'stop'],
    hidden: true,
    summary: 'Deprecated compatibility command for stopping terminal processes',
    usage: 'quirky terminal stop --worktree <selector> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree'],
    notes: [
      'Deprecated: use terminal close --worktree <selector> --all to stop the processes and durably remove their terminal surfaces.'
    ]
  },
  {
    path: ['terminal', 'create'],
    summary: 'Create a terminal session in the current worktree',
    usage:
      'quirky terminal create [--worktree <selector>] [--title <name>] [--command <text>] [--focus] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'command', 'title', 'focus'],
    notes: [
      'Creates a visible terminal tab without switching focus when possible; falls back to a background handle if the UI cannot adopt it. Pass --focus to switch to it.',
      'This creates a terminal and runs --command in it. To start an agent, use `quirky agent launch` (or `quirky worktree create --agent` for a new checkout), which starts the agent in a terminal, or a chat with --agent chat.'
    ],
    examples: [
      'quirky terminal create --json',
      'quirky terminal create --worktree active --command "pnpm dev" --json',
      'quirky terminal create --worktree path:/projects/myapp --title "RUNNER" --command "npm test"',
      'quirky terminal create --worktree path:/projects/myapp --command "pnpm dev" --focus'
    ]
  },
  {
    path: ['terminal', 'switch'],
    // Why: `focus` is the legacy verb for this action; keep it working as an
    // alias rather than a duplicate spec + handler registration.
    aliases: [['terminal', 'focus']],
    summary: 'Switch to a terminal tab in the UI',
    usage: 'quirky terminal switch [--terminal <handle>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal'],
    notes: [
      "With --environment, the desktop app on this machine switches to that server's terminal; a server has no window of its own."
    ],
    examples: ['quirky terminal switch --terminal term_abc123']
  },
  TERMINAL_CLOSE_COMMAND_SPEC,
  {
    path: ['terminal', 'rename'],
    summary: 'Set or clear the title of a terminal tab',
    usage: 'quirky terminal rename [--terminal <handle>] [--title <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'title'],
    notes: ['Omit --title or pass an empty string to reset to the auto-generated title.'],
    examples: [
      'quirky terminal rename --terminal term_abc123 --title "RUNNER"',
      'quirky terminal rename --terminal term_abc123 --json'
    ]
  },
  TERMINAL_SET_PANE_TITLE_COMMAND_SPEC,
  {
    path: ['terminal', 'split'],
    summary: 'Split an existing terminal pane',
    usage:
      'quirky terminal split [--terminal <handle>] [--direction horizontal|vertical] [--command <text>] [--retry-split <leafId>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'terminal', 'direction', 'command', 'retry-split'],
    notes: [
      'A timeout does not mean the split failed: the pane may still open and run --command. Re-run the same command with --retry-split <leafId> from the error to wait for that pane instead of splitting again.'
    ],
    examples: [
      'quirky terminal split --terminal term_abc123 --direction horizontal --json',
      'quirky terminal split --terminal term_abc123 --command "codex"'
    ]
  }
]
