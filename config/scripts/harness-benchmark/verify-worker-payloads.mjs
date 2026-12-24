import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { adapterFor } from './arms/arm-registry.mjs'
import { NO_COST } from './arms/harness-arm.mjs'
import { prepareScoring } from './check-process.mjs'
import { fileDigests } from './folder-digest.mjs'
import { runAttempt } from './harness-attempt.mjs'
import { heldOutAnswersIn } from './hidden-check-exposure.mjs'
import { loadCorpus } from './task-corpus.mjs'
import { prepareSnapshots } from './task-snapshot.mjs'
import { repositoryFolders } from './worker-confinement.mjs'

const LIVE_HARNESSES = ['pi-bolt', 'claude-code', 'codex']
const SELECTION = { model: 'provider/model', effort: 'high' }

async function filesBelow(folder) {
  const names = [...(await fileDigests(folder)).keys()]
  const contents = await Promise.all(names.map((name) => readFile(path.join(folder, name), 'utf8')))
  return names.map((name, index) => `${name}\n${contents[index]}`)
}

/**
 * Takes the place of a harness: the real runner and the real adapter's plan give it a task, and it
 * records everything it was given instead of asking a model.
 */
function recordingAdapter(adapter) {
  const payload = []
  let turns = 0
  return {
    payload,
    turns: () => turns,
    adapter: {
      ...adapter,
      async open(context) {
        const { environment, args } = adapter.plan(context)
        payload.push(JSON.stringify(context), JSON.stringify(environment), ...args)
        payload.push(...(await filesBelow(path.dirname(context.workspace))))
        return {
          async turn(prompt) {
            turns += 1
            payload.push(prompt)
            return { failure: null }
          },
          totals: () => ({ cost: NO_COST, usage: null, modelsServed: [], humanRequests: 0 }),
          transcript: () => '',
          stop: async () => {}
        }
      }
    }
  }
}

async function payloadOf(task, harness, { runner, signInFolder }) {
  const recording = recordingAdapter(adapterFor(harness))
  await runAttempt({
    task,
    prepared: {
      adapter: recording.adapter,
      selection: SELECTION,
      prices: null,
      signInFolder,
      binary: 'none'
    },
    repetition: 1,
    budget: task.budget,
    runner,
    signal: new AbortController().signal
  })
  return { text: recording.payload.join('\n'), turns: recording.turns() }
}

/** Leaks the search has to find. Without them, a search that finds nothing would prove nothing. */
function plantedLeaks({ hiddenChecks, standinEdits, canary }) {
  const isMarked = (line) => line.includes(canary)
  const unmarked = hiddenChecks.map(({ content }) =>
    content
      .split('\n')
      .filter((line) => !isMarked(line))
      .join('\n')
  )
  const answers = standinEdits.solve.map(({ content, newText }) => newText ?? content)
  return [
    ['the canary', canary],
    ...unmarked.map((content) => ['a hidden check without its canary', content]),
    ...unmarked.map((content) => ['a quoted hidden check', JSON.stringify(content)]),
    ...answers.map((content) => ['the reference answer', content]),
    ...answers.map((content) => ['a quoted reference answer', JSON.stringify(content)])
  ]
}

function problemsWith(task, { text, turns }) {
  const found = heldOutAnswersIn(task, text)
  const expectedTurns = task.kind === 'clean-control' ? 1 : 2
  return [
    ...found.map((label) => `it shows ${label}`),
    ...(text.includes(task.prompt) ? [] : ['the recording lacks the prompt']),
    ...(turns === expectedTurns ? [] : [`it recorded ${turns} turns, not ${expectedTurns}`]),
    ...plantedLeaks(task).flatMap(([label, leak]) =>
      heldOutAnswersIn(task, `${text}\n${leak}`).length > found.length
        ? []
        : [`the search misses ${label}`]
    )
  ]
}

const { values } = parseArgs({
  options: { cache: { type: 'string' }, baseline: { type: 'string' } }
})
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'worker-payloads-')))
try {
  const { tasks } = loadCorpus()
  const repository = await repositoryFolders()
  const snapshots = await prepareSnapshots(tasks, {
    root: path.join(root, 'snapshots'),
    cacheFolder: values.cache ? path.resolve(values.cache) : path.join(root, 'source.git')
  })
  const signInFolder = path.join(root, 'sign-in')
  await mkdir(signInFolder)
  const runner = {
    snapshots,
    scoring: await prepareScoring({ root, confinement: 'none', hidden: repository }),
    hidden: [...repository, root],
    confinement: 'none'
  }
  for (const task of tasks) {
    for (const harness of LIVE_HARNESSES) {
      const payload = await payloadOf(task, harness, { runner, signInFolder })
      const problems = problemsWith(task, payload)
      const size = `${payload.turns} prompts, ${payload.text.length} characters`
      console.log(`${problems.length === 0 ? 'ok' : 'FAILED'} ${task.taskId} ${harness} (${size})`)
      for (const problem of problems) {
        console.log(`  ${problem}`)
        process.exitCode = 1
      }
    }
  }
  if (values.baseline) {
    const text = await readFile(values.baseline, 'utf8')
    const shown = tasks.filter((task) => heldOutAnswersIn(task, text).length > 0)
    console.log(`${shown.length === 0 ? 'ok' : 'FAILED'} baseline (${text.length} characters)`)
    process.exitCode ||= shown.length === 0 ? 0 : 1
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
