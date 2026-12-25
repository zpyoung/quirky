import { DISMISS_REASON_CHARS } from '../../shared/fork-loops/loop-finding'
import { LOOP_RACE_REPORT_LIMIT } from '../../shared/fork-loops/loop-race-api'
import { GLOBAL_FLAGS, type CommandSpec } from '../args'

const EXAMPLE_LOOP = 'loop_01J000000000000000000000'
const EXAMPLE_RACE = '3f0c9a52'
const NOT_FOR_ITS_OWN_AGENTS = "A loop's own agents can't do it."

export const LOOP_AGENT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['loop', 'agents'],
    summary: 'Show who works on a loop, why, and what comes next',
    usage: 'quirky loop agents <loopId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id'],
    positionalArgs: ['loop-id'],
    notes: [
      "Lists every agent the loop may use and why one can't take over, each change with its reason and result, and what the critic found.",
      'The model is the one that was asked for. A terminal agent does not say which one it runs.'
    ],
    examples: [`quirky loop agents ${EXAMPLE_LOOP}`]
  },
  {
    path: ['loop', 'dismiss-finding'],
    summary: "Close a critic's finding that is not a defect",
    usage: 'quirky loop dismiss-finding <loopId> <findingId> --reason <text> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'finding-id', 'reason'],
    positionalArgs: ['loop-id', 'finding-id'],
    notes: [
      '`quirky loop agents` lists the findings and their ids.',
      `The reason is kept with the finding, in at most ${DISMISS_REASON_CHARS} characters. ${NOT_FOR_ITS_OWN_AGENTS}`
    ],
    examples: [
      `quirky loop dismiss-finding ${EXAMPLE_LOOP} r2-1 --reason "The old format is no longer read"`
    ]
  }
]

export const LOOP_RACE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['loop', 'race'],
    summary: 'Let several agents work on a goal at once and apply one checked result',
    usage: 'quirky loop race <loopId> [--compare <raceId> --waves <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'compare', 'waves'],
    positionalArgs: ['loop-id'],
    notes: [
      'Set it up first with `quirky loop edit --race <file>`. Each worker costs its own time and money, held from the loop before any starts.',
      'A running loop starts the race after the current iteration. On a paused loop it also resumes the loop.',
      '--compare repeats an earlier race from the same start with another number of waves, to see which way of working did better. Its results are never applied.',
      NOT_FOR_ITS_OWN_AGENTS
    ],
    examples: [
      `quirky loop race ${EXAMPLE_LOOP}`,
      `quirky loop race ${EXAMPLE_LOOP} --compare ${EXAMPLE_RACE} --waves 3`
    ]
  },
  {
    path: ['loop', 'races'],
    summary: 'Show the races of a loop, what each worker did and what it cost',
    usage: 'quirky loop races <loopId> [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'limit'],
    positionalArgs: ['loop-id'],
    notes: [
      `Newest first, at most ${LOOP_RACE_REPORT_LIMIT}. It prints the commands an open race takes an answer with.`
    ],
    examples: [`quirky loop races ${EXAMPLE_LOOP} --limit 1`]
  },
  {
    path: ['loop', 'race-answer'],
    summary: 'Apply a result of a race, keep your files, or cancel the race',
    usage:
      'quirky loop race-answer <loopId> <raceId> (--apply <checkpoint> --token <token> (--path <file>... | --owned) | --keep | --cancel | --check-saved) [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'loop-id',
      'race-id',
      'apply',
      'token',
      'path',
      'owned',
      'keep',
      'cancel',
      'check-saved'
    ],
    booleanFlags: ['owned', 'keep', 'cancel', 'check-saved'],
    positionalArgs: ['loop-id', 'race-id'],
    repeatableFlags: ['path'],
    destructive: true,
    notes: [
      '`quirky loop restore <loopId> <checkpoint>` shows what a result would change and prints the token. It is refused when a listed file changed after that.',
      '--path names the files to write; --owned names every file only the loop changed.',
      '--check-saved finishes an interrupted race from what its workers had saved. No worker starts.',
      NOT_FOR_ITS_OWN_AGENTS
    ],
    examples: [
      `quirky loop race-answer ${EXAMPLE_LOOP} ${EXAMPLE_RACE} --apply 7 --token 5f0c2a --owned`,
      `quirky loop race-answer ${EXAMPLE_LOOP} ${EXAMPLE_RACE} --keep`
    ]
  }
]
