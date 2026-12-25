import { GLOBAL_FLAGS, type CommandSpec } from '../args'

const EXAMPLE_LOOP = 'loop_01J000000000000000000000'

export const LOOP_CHECKPOINT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['loop', 'checkpoints'],
    summary: 'Compare the results a loop can go back to',
    usage: 'quirky loop checkpoints <loopId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id'],
    positionalArgs: ['loop-id'],
    notes: [
      'Lists the baseline, the best verified result and the latest state, with what each measured and whether its files can still be restored.',
      'A goal with trade-offs also compares the results on every number, with the reason a result is out and the question that is left for you.',
      'Effects are things restoring files cannot undo, such as a commit or a deployment.'
    ],
    examples: [`quirky loop checkpoints ${EXAMPLE_LOOP}`]
  },
  {
    path: ['loop', 'choose'],
    summary: "Pick which of a loop's results you prefer",
    usage: 'quirky loop choose <loopId> (<checkpoint> | --clear) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'checkpoint', 'clear'],
    booleanFlags: ['clear'],
    positionalArgs: ['loop-id', 'checkpoint'],
    notes: [
      "It keeps that result's files until you choose another or use --clear. It changes nothing in the workspace; use loop restore for that.",
      "A loop's own terminal can't do it."
    ],
    examples: [`quirky loop choose ${EXAMPLE_LOOP} 2`, `quirky loop choose ${EXAMPLE_LOOP} --clear`]
  },
  {
    path: ['loop', 'restore'],
    summary: 'Preview, copy out or apply an earlier result of a paused or ended loop',
    usage:
      'quirky loop restore <loopId> <checkpoint> [--export | --apply <token> (--path <file>... | --owned) [--include-not-owned]] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'loop-id',
      'checkpoint',
      'export',
      'apply',
      'path',
      'owned',
      'include-not-owned'
    ],
    positionalArgs: ['loop-id', 'checkpoint'],
    repeatableFlags: ['path'],
    destructive: true,
    notes: [
      'Without --export or --apply it only shows what would change, and prints the token --apply needs.',
      '--apply writes only the files you name with --path, or every file the loop alone changed with --owned. It is refused when any listed file changed after the preview.',
      '--include-not-owned also writes named files that someone else changed, or that nobody is known to have changed.',
      '--export copies the result into a new folder and leaves the workspace alone. Quirky never deletes that folder.',
      'The git index, HEAD and spent budget stay as they are.',
      'It withdraws a restore the loop is asking about. A loop with a goal refuses --apply from its own terminal.'
    ],
    examples: [
      `quirky loop restore ${EXAMPLE_LOOP} 3`,
      `quirky loop restore ${EXAMPLE_LOOP} 3 --export`,
      `quirky loop restore ${EXAMPLE_LOOP} 3 --apply 5f0c2a --path src/parser.ts`
    ]
  },
  {
    path: ['loop', 'keep'],
    summary: 'Keep the current files even though an earlier result was better',
    usage: 'quirky loop keep <loopId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id'],
    positionalArgs: ['loop-id'],
    notes: [
      'The loop starts a new exploration allowance from here. A paused loop stays paused until you resume it.',
      'It also declines a restore the loop is asking about.',
      "The own terminal of a loop with a goal can't do it."
    ],
    examples: [`quirky loop keep ${EXAMPLE_LOOP}`]
  },
  {
    path: ['loop', 'effect'],
    summary: 'Record something a loop did that restoring files cannot undo',
    usage: 'quirky loop effect <loopId> <description> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'loop-id', 'description'],
    positionalArgs: ['loop-id', 'description'],
    notes: [
      'A loop with a goal refuses it from its own terminal while the loop waits for a person.'
    ],
    examples: [`quirky loop effect ${EXAMPLE_LOOP} "Deployed the preview site"`]
  }
]
