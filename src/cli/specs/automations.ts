import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

const AUTOMATION_TARGET_FLAGS = [
  'repo',
  'workspace',
  'project',
  'host',
  'project-host-setup',
  'source-context',
  'workspace-mode',
  'base-branch',
  'setup'
]
const AUTOMATION_SCHEDULE_FLAGS = ['trigger', 'schedule', 'time', 'day', 'timezone']
const AUTOMATION_PRECHECK_FLAGS = ['precheck', 'precheck-timeout']
const AUTOMATION_LAUNCH_FLAGS = ['model', 'effort']
const AUTOMATION_STATE_SWITCHES = ['enabled', 'disabled', 'reuse-session', 'fresh-session']
const AUTOMATION_STATE_FLAGS = [...AUTOMATION_STATE_SWITCHES, 'missed-run-grace-minutes']

export const AUTOMATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['automations', 'list'],
    summary: 'List scheduled Quirky automations',
    usage: 'quirky automations list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['quirky automations list', 'quirky automations list --json']
  },
  {
    path: ['automations', 'show'],
    summary: 'Show one Quirky automation',
    usage: 'quirky automations show <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    examples: ['quirky automations show 2f9e...', 'quirky automations show --id 2f9e... --json']
  },
  {
    path: ['automations', 'create'],
    summary: 'Create a scheduled Quirky automation',
    usage:
      'quirky automations create --name <name> --trigger <preset|cron|rrule> --prompt <text> --provider <agent> [--model <id>] [--effort <value>] [--precheck <command>] [--setup run|skip] [--repo <selector>|--workspace <selector>|--project <id-or-name> [--host <host>]|--project-host-setup <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'name',
      'prompt',
      'provider',
      'extra-agent-args',
      ...AUTOMATION_LAUNCH_FLAGS,
      ...AUTOMATION_PRECHECK_FLAGS,
      ...AUTOMATION_TARGET_FLAGS,
      ...AUTOMATION_SCHEDULE_FLAGS,
      ...AUTOMATION_STATE_FLAGS
    ],
    notes: [
      '--trigger accepts a preset: hourly, daily, weekdays or weekly (--time HH:MM, default 09:00; --day 0-6 for weekly, default 1 = Monday), e.g. --trigger daily --time 08:30. Or a 5-field cron expression, e.g. --trigger "*/10 * * * *" (every 10 minutes) or "0 9 * * 1-5" (weekdays at 9:00). Or an RRULE: FREQ=HOURLY with BYMINUTE (FREQ=HOURLY;BYMINUTE=15), FREQ=DAILY with BYHOUR and BYMINUTE (FREQ=DAILY;BYHOUR=9;BYMINUTE=0), or FREQ=WEEKLY with BYDAY, BYHOUR and BYMINUTE (FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9;BYMINUTE=0), with no RRULE: prefix, DTSTART, UNTIL or COUNT.',
      'A trigger always repeats until the automation is removed.',
      'When --repo is omitted, the CLI uses the enclosing Quirky worktree when one can be resolved from cwd.',
      'Use --project, or --project-host-setup, to run on a specific project host setup. --project takes the project id or the display name from `quirky project list`, and --host is only needed when the project is set up on more than one host.',
      '--host takes local, ssh:<target-id>, runtime:<environment-id>, or the bare host name `quirky host list` prints for any of them.',
      'Use --source-context with a JSON TaskSourceContext when task/provider data should come from a specific host/account; pass null on edit to clear it.',
      'Use --workspace to run in an existing worktree. With --repo or a project target, the automation creates a new worktree per run; with no target, a local create runs in the current Quirky worktree unless you pass --workspace-mode new-per-run.',
      'Use --setup run|skip for repository setup on new-per-run automations. Explicit choices override the repository setup policy and need a host running current Quirky. When omitted on create, no choice is saved.',
      'Use --precheck to run a command only before scheduled runs; exit code 0 continues, any other exit, error, or timeout skips the run.',
      'Use --precheck-timeout <seconds> to set the time limit (default 60 seconds). Skips appear in Quirky run history and quirky automations runs --id <automation-id> as skipped_precheck.',
      'Run now in Quirky and quirky automations run intentionally bypass the precheck so you can test or override the scheduled condition.',
      'Use --model and optional --effort for structured launch settings.',
      '--provider pi-bolt (or its registered plugin id) creates a Pi-Bolt chat automation: it always runs as a chat, never a terminal, and its --model/--effort are Pi model and thinking-level values.',
      'On edit, pass inherit to --model or --effort to clear that saved value.',
      'Use --reuse-session only with existing-workspace automations to submit later runs to the previous live automation session when it is still available. Use --fresh-session to disable reuse.',
      'Use --extra-agent-args="--model opus --effort high" to add arguments after the host\'s default agent Arguments on each fresh run. Only model, effort, and a few safe options are accepted (Claude, Codex, CodeBuddy, Cursor, Grok, OMP); extras cannot be combined with --reuse-session. On edit, --extra-agent-args= clears them.'
    ],
    examples: [
      'quirky automations create --name "Daily review" --trigger daily --prompt "Review open changes" --provider codex',
      'quirky automations create --name "Pi-Bolt review" --trigger daily --prompt "Review open changes" --provider pi-bolt --model provider/model-x --effort high',
      'quirky automations create --name "Weekday triage" --trigger "0 9 * * 1-5" --prompt "Triage issues" --provider claude --repo my-repo',
      'quirky automations create --name "PR review" --trigger hourly --precheck "gh pr list --json number -q .[0].number" --prompt "Review requested PRs" --provider codex',
      'quirky automations create --name "Docs pass" --trigger daily --prompt "Tidy the docs" --provider claude --extra-agent-args="--model opus --effort high --add-dir docs"'
    ]
  },
  {
    path: ['automations', 'edit'],
    summary: 'Edit an Quirky automation',
    usage:
      'quirky automations edit <id> [--name <name>] [--trigger <preset|cron|rrule>] [--model <id|inherit>] [--effort <value|inherit>] [--setup run|skip] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'name',
      'prompt',
      'provider',
      'extra-agent-args',
      ...AUTOMATION_LAUNCH_FLAGS,
      ...AUTOMATION_PRECHECK_FLAGS,
      ...AUTOMATION_TARGET_FLAGS,
      ...AUTOMATION_SCHEDULE_FLAGS,
      ...AUTOMATION_STATE_FLAGS
    ],
    booleanFlags: AUTOMATION_STATE_SWITCHES,
    positionalArgs: ['id'],
    notes: [
      'Naming --provider pi-bolt pairs the edit with a chat surface, so a Pi-Bolt automation can never be edited onto a terminal launch.',
      'Use --setup run|skip only for new-per-run automations. Omit it to preserve the saved setup choice.',
      'Omit --precheck to keep the saved precheck and its timeout; pass --precheck-timeout alone to retime the saved command, or --precheck "" to remove the precheck.',
      'Omit --base-branch to keep the saved base branch; pass --base-branch= or --base-branch "" to go back to the repository default base.'
    ],
    examples: [
      'quirky automations edit 2f9e... --disabled',
      'quirky automations edit --id 2f9e... --trigger "30 * * * *" --json',
      'quirky automations edit 2f9e... --extra-agent-args='
    ]
  },
  {
    path: ['automations', 'remove'],
    destructive: true,
    summary: 'Remove an Quirky automation and its run history',
    usage: 'quirky automations remove <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    examples: ['quirky automations remove 2f9e...', 'quirky automations remove --id 2f9e... --json']
  },
  {
    path: ['automations', 'run'],
    summary: 'Run an Quirky automation now',
    usage: 'quirky automations run <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: [
      'Use the full automation UUID from quirky automations list; shortened prefixes are not accepted.',
      'Like Run now in Quirky, this manually starts a run without executing the precheck; prechecks gate scheduled runs only.',
      'Waits up to 10 seconds for the run to launch. If the host refuses or fails the launch (for example the project or host is unavailable), it exits non-zero with the reason.',
      'A queued or dispatching run has been accepted but may not have a workspace or terminal yet. Use quirky automations runs --id <automation-id> to follow its progress.'
    ],
    examples: [
      'quirky automations run 497bafa9-5a97-4f85-9e48-2b211b8f31fa',
      'quirky automations run --id 497bafa9-5a97-4f85-9e48-2b211b8f31fa --json'
    ]
  },
  {
    path: ['automations', 'runs'],
    summary: 'List automation run history',
    usage:
      'quirky automations runs [--id <automation-id>] [--limit <n>] [--cursor <cursor>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'limit', 'cursor'],
    notes: [
      'Without --limit or --cursor, reads the whole history in pages, so a large history from a paired server still fits in its replies.',
      'With --limit or --cursor, prints one page (newest first, at most 100 runs) and its nextCursor; pass that as --cursor for the next page.'
    ],
    examples: [
      'quirky automations runs',
      'quirky automations runs --id 2f9e... --json',
      'quirky automations runs --limit 20 --json'
    ]
  }
]
