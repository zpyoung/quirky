import { GLOBAL_FLAGS, type CommandSpec } from '../args'
import { LOOP_GOAL_EDIT_SWITCHES, LOOP_GOAL_VALUE_FLAGS } from './adaptive-options'
import { LOOP_AGENT_RACE_CLEAR_FLAGS, LOOP_AGENT_RACE_VALUE_FLAGS } from './agent-race-options'
import { LOOP_BUDGET_COMMAND_SPECS } from './budget-commands'
import { LOOP_BUDGET_FLAGS } from './budget-options'
import { LOOP_DECISION_COMMAND_SPECS } from './decision-commands'
import { LOOP_HANDOFF_EDIT_FLAGS, LOOP_HANDOFF_FLAGS } from './handoff-flags'
import { LOOP_REFEREE_EDIT_FLAGS, LOOP_REFEREE_FLAGS } from './referee-flags'
import { LOOP_RESET_APPROVAL_CLEAR_FLAG, LOOP_RESET_APPROVAL_FLAG } from './reset-approval-option'
import { LOOP_RUBRIC_FLAGS } from './rubric-options'
import { LOOP_CHECKPOINT_POLICY_FLAGS, LOOP_TRADEOFF_FLAGS } from './tradeoff-options'

const CREATE_FLAGS = [
  'worktree',
  'name',
  'agent',
  'preset',
  'prompt',
  'queue-item',
  'repeat-queue',
  'every',
  'anchor',
  'session',
  ...LOOP_HANDOFF_FLAGS,
  ...LOOP_REFEREE_FLAGS,
  'check',
  'check-timeout',
  'check-when',
  'evaluator',
  'max-iterations',
  'max-minutes',
  'max-cost',
  'no-progress',
  'protected-path',
  'checkpoint-commits',
  'ask-before-next',
  'resume-at-reset',
  'flow-queries',
  ...LOOP_GOAL_VALUE_FLAGS,
  ...LOOP_BUDGET_FLAGS.filter((flag) => !flag.startsWith('no-')),
  ...LOOP_RUBRIC_FLAGS.filter((flag) => !flag.startsWith('no-')),
  ...LOOP_TRADEOFF_FLAGS.filter((flag) => !flag.startsWith('no-')),
  ...LOOP_CHECKPOINT_POLICY_FLAGS,
  LOOP_RESET_APPROVAL_FLAG,
  ...LOOP_AGENT_RACE_VALUE_FLAGS
]

const GOAL_USAGE =
  '[--objective complete|improve|maintain] [--metric <command>] [--unit <unit>] [--better higher|lower] [--min-change <n>] [--target <n>] [--healthy-min <n>] [--healthy-max <n>] [--sample-every <minutes>] [--constraint <command>]... [--rubric-file <path>] [--rubric-assessor claude|codex] [--tradeoffs-file <path>] [--keep-output <path>]... [--recovery off|ask|automatic] [--recovery-after <n>] [--ask-before-reset] [--objective-file <path|->] [--require-limit cost|time]... [--max-resets <n>] [--max-concurrency <n>] [--reserve-cost <usd>] [--reserve-minutes <n>] [--exploration keep-going|new-approach|other-agents] [--agents-file <path>] [--race <path>]'

const GOAL_SWITCHES = [
  ...LOOP_GOAL_EDIT_SWITCHES,
  'no-budget',
  'no-rubric',
  'no-tradeoffs',
  LOOP_RESET_APPROVAL_CLEAR_FLAG,
  ...LOOP_AGENT_RACE_CLEAR_FLAGS
]

const EDIT_CLEAR_FLAGS = [
  'no-check',
  'no-evaluator',
  'no-max-iterations',
  'no-max-minutes',
  'no-max-cost',
  'no-protected-paths',
  ...GOAL_SWITCHES
]

const EDIT_FLAGS = [
  ...CREATE_FLAGS.filter((flag) => !['worktree', 'agent', 'preset', 'queue-item'].includes(flag)),
  ...EDIT_CLEAR_FLAGS,
  ...LOOP_HANDOFF_EDIT_FLAGS,
  ...LOOP_REFEREE_EDIT_FLAGS
]

export const LOOP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['loop', 'create'],
    summary: 'Start an agent loop in a worktree',
    usage:
      'quirky loop create --agent <agent> [--worktree <selector>] [--name <name>] [--preset until-done|interval|queue] (--prompt <text> | --queue-item <text>...) [--repeat-queue] [--every <minutes>] [--anchor from-end|wall-clock] [--session fresh|continue] [--handoff continue|handoff|evidence-only|clean|adaptive] [--handoff-file <path>]... [--referee advise|act] [--check <command>] [--check-timeout <seconds>] [--check-when every-iteration|on-claim] [--evaluator <condition>] [--max-iterations <n>] [--max-minutes <n>] [--max-cost <usd>] [--no-progress] [--protected-path <glob>]... [--checkpoint-commits] [--ask-before-next] [--resume-at-reset] [--flow-queries] ' +
      `${GOAL_USAGE} [--json]`,
    allowedFlags: [...GLOBAL_FLAGS, ...CREATE_FLAGS],
    repeatableFlags: [
      'queue-item',
      'protected-path',
      'constraint',
      'require-limit',
      'keep-output',
      'handoff-file'
    ],
    notes: [
      'Defaults to the current worktree. The loop runs in the Quirky app, so it keeps going after this command returns.',
      'until-done repeats --prompt whenever the agent goes idle; interval repeats it every --every minutes; queue sends each --queue-item once, in order.',
      'The check command, the evaluator condition, or both decide when the loop is done. The agent printing DONE only counts as a claim.',
      '--handoff decides what each new session inherits, in place of --session, so pass only one of them. --handoff-file names a workspace file to point it to.',
      'Omit the --max-* flags and the loop has no cap on that measure.',
      '--flow-queries adds what Code Intelligence cites about the changes so far to each prompt. It decides nothing and never builds an index.',
      'Boolean flags default to off; pass --flag=false to be explicit.',
      'With --objective the loop measures a goal: complete needs --check, --evaluator or --rubric-file; improve needs --metric, --unit, --better and --min-change; maintain needs --metric, --unit and --healthy-min or --healthy-max.',
      '--referee advise records after each iteration whether the approach still pays off; act also lets the loop follow that advice. It needs --objective or --objective-file.',
      '--constraint is a command that must also pass. A result that breaks one never counts.',
      '--rubric-file is a JSON rubric for a separate reviewer model. For complete, the result must pass it. For improve, it also compares each version with the best earlier one, without replacing the metric.',
      '--rubric-assessor selects the separate judge a rubric runs on, explicitly. A Codex loop needs it: without it the host refuses the rubric instead of sending its evidence to another provider unasked. Claude is the only judge that runs without tools today, so it is the only selection that can judge.',
      '--tradeoffs-file is JSON that names other numbers an improve goal measures. The loop then keeps every result that does best on some mix of them, and asks which one you prefer unless the file has an order.',
      '--keep-output names a file or folder to save with each result when git does not hold it. A folder workspace needs it for trade-offs.',
      '--recovery says what a loop with a goal does when results get worse than the best one: ask waits for you, automatic goes back to the best result by itself. --recovery-after is how many worse iterations in a row are allowed first, 3 unless you say otherwise. In a folder workspace only what --keep-output names can come back.',
      '--ask-before-reset makes a loop with a goal wait for you before it ends a session that is stuck and starts a new one.',
      '--exploration says what a loop with a goal does when progress stalls: keep-going pauses, new-approach first tries a new session and then a different approach, and other-agents also hands the work to the agents in --agents-file. The last two need --no-progress.',
      '--agents-file is JSON with the whole agent plan: the level, other agents and an independent critic. --exploration replaces its level.',
      '--race is JSON that lets several agents work on the goal at once, each in its own copy. Start a race with `quirky loop race`.',
      '--objective-file takes the JSON at .result.config.adaptive of `quirky loop show --json`, or - for stdin.'
    ],
    examples: [
      'quirky loop create --agent claude --prompt "Fix the failing tests" --check "pnpm test" --max-iterations 10',
      'quirky loop create --agent codex --preset interval --every 10 --prompt "Check the PR" --check "gh pr checks" --max-minutes 480',
      'quirky loop create --agent claude --preset queue --queue-item "Add the endpoint" --queue-item "Write its tests"',
      'quirky loop create --agent claude --prompt "Make the parser faster" --objective improve --metric "node bench.mjs" --unit ms --better lower --min-change 5 --constraint "pnpm test" --max-iterations 10'
    ]
  },
  {
    path: ['loop', 'list'],
    summary: 'List loops',
    usage: 'quirky loop list [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree'],
    examples: ['quirky loop list', 'quirky loop list --worktree current --json']
  },
  {
    path: ['loop', 'show'],
    summary: 'Show a loop, its pause reason, and recent iterations',
    usage: 'quirky loop show <loopId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id'],
    positionalArgs: ['loop-id'],
    examples: ['quirky loop show loop_01J000000000000000000000']
  },
  {
    path: ['loop', 'pause'],
    summary: 'Pause a loop after the current iteration',
    usage: 'quirky loop pause <loopId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id'],
    positionalArgs: ['loop-id'],
    examples: ['quirky loop pause loop_01J000000000000000000000']
  },
  {
    path: ['loop', 'resume'],
    summary: 'Resume a paused loop, optionally granting more iterations',
    usage: 'quirky loop resume <loopId> [--add-iterations <n>] [--revision <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'add-iterations', 'revision'],
    positionalArgs: ['loop-id'],
    notes: [
      '--add-iterations raises the iteration cap by n so a loop paused at its cap can continue.',
      'If the loop changes while it is being resumed, nothing is resumed and you are asked to look again.',
      '--revision names the state you read with `quirky loop show`. A loop that changed since is not resumed.'
    ],
    examples: ['quirky loop resume loop_01J000000000000000000000 --add-iterations 5']
  },
  {
    path: ['loop', 'stop'],
    summary: 'Stop a loop after the current iteration, or immediately with --now',
    usage: 'quirky loop stop <loopId> [--now] [--revision <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'now', 'revision'],
    positionalArgs: ['loop-id'],
    destructive: true,
    notes: [
      'A stopped loop cannot be resumed. --now aborts the iteration in flight.',
      '--revision names the state you read with `quirky loop show`. A loop that changed since is not stopped.'
    ],
    examples: [
      'quirky loop stop loop_01J000000000000000000000',
      'quirky loop stop loop_01J000000000000000000000 --now'
    ]
  },
  {
    path: ['loop', 'steer'],
    summary: 'Add a note to the next iteration prompt',
    usage: 'quirky loop steer <loopId> <text> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'text'],
    positionalArgs: ['loop-id', 'text'],
    examples: ['quirky loop steer loop_01J000000000000000000000 "Focus on the parser first"']
  },
  {
    path: ['loop', 'edit'],
    summary: 'Change a loop prompt, done signal, caps, or options',
    usage:
      'quirky loop edit <loopId> [--name <name>] [--prompt <text>] [--repeat-queue] [--every <minutes>] [--anchor from-end|wall-clock] [--session fresh|continue] [--handoff continue|handoff|evidence-only|clean|adaptive] [--handoff-file <path>]... [--handoff-checkpoint <checkpoint>] [--no-handoff] [--referee advise|act] [--no-referee] [--check <command>] [--check-timeout <seconds>] [--check-when every-iteration|on-claim] [--evaluator <condition>] [--max-iterations <n>] [--max-minutes <n>] [--max-cost <usd>] [--no-progress] [--protected-path <glob>]... [--no-check] [--no-evaluator] [--no-max-iterations] [--no-max-minutes] [--no-max-cost] [--no-protected-paths] [--checkpoint-commits] [--ask-before-next] [--resume-at-reset] [--flow-queries] ' +
      `${GOAL_USAGE} [--standard] [--no-target] [--no-constraints] [--no-budget] [--no-rubric] [--no-tradeoffs] [--no-ask-before-reset] [--no-agents] [--no-race] [--json]`,
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', ...EDIT_FLAGS],
    booleanFlags: [...GOAL_SWITCHES, 'no-handoff', 'no-referee'],
    positionalArgs: ['loop-id'],
    repeatableFlags: [
      'protected-path',
      'constraint',
      'require-limit',
      'keep-output',
      'handoff-file'
    ],
    notes: [
      'Only the flags you pass change; everything else keeps its current value. Changes apply from the next iteration.',
      'Put the loop id before any boolean flag so the id is not read as the flag value.',
      '--handoff-checkpoint names the verified result new sessions build on; the loop pauses once it is withdrawn. --no-handoff returns the loop to --session.',
      '--handoff-file replaces the list of files. A file already on it keeps the digest approved for it.',
      '--referee advise records after each iteration whether the approach still pays off; act also lets the loop follow that advice. It needs a loop with an objective.',
      'The --no-check, --no-evaluator, --no-max-*, and --no-protected-paths flags remove that setting; combining one with its setting flag is an error.',
      'Goal flags change only what they name. --constraint replaces the command constraints and keeps those with bounds; use --no-constraints to remove them all. --objective-file replaces the goal, and --standard removes the goal, its budget, its checkpoint policy, --referee, its agent plan and its race settings but keeps the --max-* limits.',
      '--recovery off keeps no more checkpoints; the ones already kept stay restorable. A loop with trade-offs needs them.',
      '--exploration changes only the level. A level that uses no other agents also drops them from the plan, unless a fixed rotation uses them.',
      "A loop's own agents can't change its agents or races."
    ],
    examples: [
      'quirky loop edit loop_01J000000000000000000000 --max-iterations 20 --check "pnpm test"'
    ]
  },
  ...LOOP_BUDGET_COMMAND_SPECS,
  ...LOOP_DECISION_COMMAND_SPECS
]
