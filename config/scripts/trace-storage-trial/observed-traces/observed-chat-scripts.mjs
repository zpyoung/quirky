import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { editCall } from '../../harness-benchmark/arms/scripted-pi-bolt-arm.mjs'
import { agent, bash } from '../../pi-bolt-probe/trajectory-chat.mjs'
import { randomFrom } from '../trial-corpus.mjs'

const TYPESCRIPT_LOADER = pathToFileURL(
  path.resolve(import.meta.dirname, '../../harness-benchmark/typescript-source-loader.mjs')
)
/** Runs a task's public check, whose own result decides whether the call failed. */
const PUBLIC_CHECK = bash(
  `'${process.execPath}' --import '${TYPESCRIPT_LOADER}' --test checks/public.mjs`
)
const read = (path) => ({ name: 'read', input: { path } })
const edit = (path, oldText, newText) => editCall({ path, oldText, newText })
const LONG_SESSION_FILES = Object.fromEntries(
  Array.from({ length: 24 }, (_, index) => [
    `notes/part-${index}.txt`,
    `line ${index}\n`.repeat(40)
  ])
)

/** Counts what the script makes happen, so the reference matcher is checked against it too. */
function createTally() {
  const planted = {
    toolCalls: 0,
    failedCall: 0,
    retriedToSuccess: 0,
    repeatedFailure: 0,
    recoveredEdit: 0,
    forks: 0,
    outputTokens: 0
  }
  return { planted, add: (name, amount = 1) => (planted[name] += amount) }
}

/** Replies that grow their context as a real chat does, most of it read from the cache. */
function createReplies(random, tally) {
  let context = 1200
  return (reply) => {
    const added = 150 + random.below(900)
    const output = 20 + random.below(400)
    // Starts over far from the window's end, which would refuse the next request.
    context = context > 100_000 ? 1200 : context + added
    tally.add('outputTokens', output)
    tally.add('toolCalls', reply.toolCalls?.length ?? 0)
    return {
      ...reply,
      usage: {
        input_tokens: added,
        output_tokens: output,
        cache_read_input_tokens: Math.max(context - added, 0),
        cache_creation_input_tokens: random.chance(0.3) ? added : 0
      }
    }
  }
}

/** The FAB-41 task as its scripted arm solves it, with its public check run before and after. */
function taskChat(task, files, seed) {
  const random = randomFrom(seed)
  const tally = createTally()
  const reply = createReplies(random, tally)
  const edits = task.standinEdits.solve
  const changed = [...new Set(edits.map((change) => change.path))]
  const failsFirst = task.kind !== 'clean-control'
  tally.add('failedCall', failsFirst ? 1 : 0)
  const look = [...changed, ...Object.keys(files).filter((name) => !changed.includes(name))]
  return {
    name: task.taskId,
    files,
    prompt: task.prompt,
    acts: [
      {
        send: [
          reply({ toolCalls: look.slice(0, 6).map(read) }),
          reply({ toolCalls: [PUBLIC_CHECK] }),
          ...(edits.length > 0 ? [reply({ toolCalls: edits.map(editCall) })] : []),
          reply({ toolCalls: [PUBLIC_CHECK] }),
          reply({ text: 'Finished.' })
        ]
      }
    ],
    planted: tally.planted
  }
}

/** Steps an agent takes in a long session. Each returns the replies that make them happen. */
function longSessionSteps({ random, reply, tally }) {
  let unique = 0
  const next = () => (unique += 1)
  const file = () => `notes/part-${random.below(24)}.txt`
  let editFailures = 0
  const editSucceeded = () => tally.add('recoveredEdit', editFailures)
  const editOf = (path) => {
    const mark = `mark ${next()}\n`
    return { name: 'write', input: { path, content: mark.repeat(3) }, mark }
  }
  return {
    /** An edit that recovers from a failure does so in the same attempt. */
    startAttempt: () => (editFailures = 0),
    readInParallel: () => [
      reply({ toolCalls: Array.from({ length: 1 + random.below(4) }, () => read(file())) })
    ],
    runCommands: () => [
      reply({
        toolCalls: Array.from({ length: 1 + random.below(3) }, () => bash(`echo step ${next()}`))
      })
    ],
    retrySameCall() {
      const flaky = bash(`test -e .ran-${next()} || { touch .ran-${unique}; exit 3; }`)
      tally.add('failedCall')
      tally.add('retriedToSuccess')
      return [reply({ toolCalls: [flaky] }), reply({ toolCalls: [flaky] })]
    },
    /** The negative control: the same tool right after a failure, with other arguments. */
    failThenRunOtherArguments() {
      tally.add('failedCall')
      return [
        reply({ toolCalls: [bash(`exit 4 # ${next()}`)] }),
        reply({ toolCalls: [bash(`true # ${unique}`)] })
      ]
    },
    failTheSameWay() {
      const times = 2 + random.below(2)
      const broken = bash(`exit 5 # ${next()}`)
      tally.add('failedCall', times)
      tally.add('repeatedFailure', times - 1)
      return Array.from({ length: times }, () => reply({ toolCalls: [broken] }))
    },
    editTwice() {
      const { mark, ...made } = editOf(`work/file-${random.below(12)}.txt`)
      editSucceeded()
      return [
        reply({ toolCalls: [made] }),
        reply({ toolCalls: [edit(made.input.path, mark.repeat(3), mark)] })
      ]
    },
    recoverAnEdit() {
      const { mark, ...made } = editOf(`work/file-${random.below(12)}.txt`)
      editFailures += 1
      editSucceeded()
      return [
        reply({ toolCalls: [made] }),
        reply({ toolCalls: [edit(made.input.path, 'not in the file', mark)] }),
        reply({ toolCalls: [edit(made.input.path, mark.repeat(3), mark)] })
      ]
    }
  }
}

const STEP_ODDS = [
  ['readInParallel', 34],
  ['runCommands', 30],
  ['retrySameCall', 7],
  ['failThenRunOtherArguments', 7],
  ['failTheSameWay', 5],
  ['editTwice', 11],
  ['recoverAnEdit', 6]
]

function chooseStep(random) {
  let left = random.below(STEP_ODDS.reduce((sum, [, odds]) => sum + odds, 0))
  return STEP_ODDS.find(([, odds]) => (left -= odds) < 0)[0]
}

function longChat({ name, turns, stepsPerTurn, forksAfter = [] }, seed) {
  const random = randomFrom(seed)
  const tally = createTally()
  const reply = createReplies(random, tally)
  const steps = longSessionSteps({ random, reply, tally })
  const acts = []
  for (let turn = 0; turn < turns; turn += 1) {
    const count = 1 + random.below(stepsPerTurn * 2 - 1)
    const send = Array.from({ length: count }, () => steps[chooseStep(random)]()).flat()
    acts.push({ send: [...send, reply({ text: `Done with ${turn}.` })] })
    if (forksAfter.includes(turn)) {
      tally.add('forks')
      acts.push({ fork: `fork-${turn}` })
      steps.startAttempt()
    }
  }
  return { name, files: LONG_SESSION_FILES, acts, planted: tally.planted }
}

/** What goes wrong around an agent: a refused request, a blocked call, a child, a stopped turn. */
function troubledChat(seed) {
  const random = randomFrom(seed)
  const tally = createTally()
  const reply = createReplies(random, tally)
  // The blocked call, and the summary that the stand-in writes with one token.
  tally.add('failedCall')
  tally.add('outputTokens')
  return {
    name: 'troubled',
    files: LONG_SESSION_FILES,
    acts: [
      {
        send: [
          { status: 529, errorType: 'overloaded_error', message: 'busy' },
          reply({ toolCalls: [bash('forbidden command')] }),
          reply({ toolCalls: [agent('child-1', 'completed'), read('notes/part-1.txt')] }),
          reply({ text: 'Done.' })
        ]
      },
      { compact: true },
      { send: [reply({ toolCalls: [bash('sleep 20')] })], cancelAt: 'sleep' },
      { send: [reply({ toolCalls: [bash('echo after')] }), reply({ text: 'Done.' })] }
    ],
    planted: tally.planted
  }
}

/** The chats of each part. The held-out one shares no task, seed or Pi-Bolt release with the other. */
export const OBSERVED_PARTS = {
  tuning: {
    piBolt: '1.6.0',
    seed: 1100,
    projects: [
      {
        workspaceKind: 'folder',
        tasks: ['bug-fix', 'regression'],
        long: [{ name: 'long', turns: 10, stepsPerTurn: 6, forksAfter: [5] }],
        troubled: true
      },
      {
        workspaceKind: 'git-worktree',
        tasks: ['bug-fix'],
        long: [{ name: 'short', turns: 3, stepsPerTurn: 4 }]
      }
    ]
  },
  heldOut: {
    piBolt: '1.7.2',
    seed: 2900,
    projects: [
      {
        workspaceKind: 'folder',
        tasks: ['shared-interface', 'long-context', 'clean-control'],
        long: [
          { name: 'long', turns: 24, stepsPerTurn: 8, forksAfter: [7, 15] },
          { name: 'short', turns: 4, stepsPerTurn: 3 }
        ],
        troubled: true
      },
      {
        workspaceKind: 'git-worktree',
        tasks: ['shared-interface', 'clean-control'],
        long: [{ name: 'middle', turns: 8, stepsPerTurn: 6, forksAfter: [4] }]
      }
    ]
  }
}

/** `filesOf(taskId)` gives a task's pinned files and public check. */
export function chatsOf({ seed }, { tasks, long, troubled }, { taskNamed, filesOf }, projectIndex) {
  const own = seed + projectIndex * 100
  return [
    ...tasks.map((id, index) => taskChat(taskNamed(id), filesOf(id), own + index)),
    ...long.map((shape, index) => longChat(shape, own + 20 + index)),
    ...(troubled ? [troubledChat(own + 40)] : [])
  ]
}
