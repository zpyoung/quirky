import { GLOBAL_FLAGS, type CommandSpec } from '../args'

const LEAD_NOTE =
  'Runs only inside a Quirky chat, as the chat named by QUIRKY_AGENT_SESSION_ID. A peer session cannot consult.'

/**
 * `quirky consult`, `quirky consult wait` and `quirky consult open-point`. The subcommands come
 * first: positional normalization stops at the first spec that matches, and `consult` takes any
 * number of words.
 */
export const CONSULT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['consult', 'wait'],
    summary: 'Resume waiting for the replies to a consult',
    usage: 'quirky consult wait --id <consultId> [--chunk-ms <ms>]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'chunk-ms'],
    positionalArgs: ['id'],
    notes: [
      LEAD_NOTE,
      'Prints one envelope as bare JSON: pending (wait again), done (the replies) or declined.'
    ],
    examples: ['quirky consult wait --id consult_01J000000000000000000000']
  },
  {
    path: ['consult', 'open-point'],
    summary: 'Record a point you and a peer still disagree on, for the owner to settle',
    usage: 'quirky consult open-point <peer> <point>',
    allowedFlags: [...GLOBAL_FLAGS, 'peer', 'text'],
    positionalArgs: ['peer', 'text'],
    variadicPositional: true,
    repeatableFlags: ['text'],
    notes: [LEAD_NOTE, 'Prints {"openPointId"} as bare JSON.'],
    examples: [
      'quirky consult open-point neon "neon says the renew holds the lock throughout; I disagree"'
    ]
  },
  {
    path: ['consult'],
    summary: 'Ask one or more peer models for a second opinion',
    usage: 'quirky consult <peer>... <brief> [--fresh] [--effort <effort>] [--chunk-ms <ms>]',
    allowedFlags: [...GLOBAL_FLAGS, 'words', 'fresh', 'effort', 'chunk-ms'],
    positionalArgs: ['words'],
    variadicPositional: true,
    repeatableFlags: ['words'],
    booleanFlags: ['fresh'],
    notes: [
      LEAD_NOTE,
      'A <peer> is a saved peer name or harness/model, such as codex/gpt-6. The first word that is neither starts the brief.',
      'Prints {"status":"started","consultId"} at once, then one envelope as bare JSON: done (the replies), declined, or pending, which says to run `quirky consult wait --id <consultId>`.',
      'Exits 0 for every envelope. Interrupting with SIGINT or SIGTERM stops the peers still replying.'
    ],
    examples: [
      'quirky consult neon fable "Is setting the flag before swapPty() safe? See src/main/pty/reattach.ts"',
      'quirky consult --fresh codex/gpt-6 "Review the retry loop in src/net/retry.ts for unbounded waits"'
    ]
  }
]
