import { appendFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { adapterFor } from './arms/arm-registry.mjs'
import { NO_COST } from './arms/harness-arm.mjs'
import { prepareScoring } from './check-process.mjs'
import { fileDigests } from './folder-digest.mjs'
import { runAttempt } from './harness-attempt.mjs'
import { heldOutAnswersIn, repeatedAnswerLines } from './hidden-check-exposure.mjs'
import { reviewedOverlapsOf } from './reviewed-answer-overlaps.mjs'
import { CHECK_FOLDER, loadCorpus } from './task-corpus.mjs'
import { copySnapshot, prepareSnapshots } from './task-snapshot.mjs'
import { repositoryFolders } from './worker-confinement.mjs'

const LIVE_HARNESSES = ['pi-bolt', 'claude-code', 'codex']
const SELECTION = { model: 'provider/model', effort: 'high' }

async function filesBelow(folder) {
  const names = [...(await fileDigests(folder)).keys()]
  const contents = await Promise.all(names.map((name) => readFile(path.join(folder, name), 'utf8')))
  return names.map((name, index) => [name, `${name}\n${contents[index]}`])
}

/**
 * Takes the place of a harness: the real runner and the real adapter's plan give it a task, and it
 * records everything it was given, and where, instead of asking a model.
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
        payload.push(['the context', JSON.stringify(context)])
        payload.push(['the environment', JSON.stringify(environment)])
        payload.push(...args.map((value) => ['an argument', value]))
        payload.push(...(await filesBelow(path.dirname(context.workspace))))
        return {
          async turn(prompt) {
            turns += 1
            payload.push([`prompt ${turns}`, prompt])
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
  return { parts: recording.payload, turns: recording.turns() }
}

const leaksIn = (task, parts) =>
  parts.flatMap(([source, text]) =>
    heldOutAnswersIn(task, text).map((label) => `${source} shows ${label}`)
  )

function problemsWith(task, { parts, turns }) {
  const expectedTurns = task.kind === 'clean-control' ? 1 : 2
  const shown = new Set(
    parts.flatMap(([, text]) => repeatedAnswerLines(task, text)).map(({ line }) => line)
  )
  return [
    ...leaksIn(task, parts),
    ...(parts.some(([, text]) => text.includes(task.prompt))
      ? []
      : ['the recording lacks the prompt']),
    ...(turns === expectedTurns ? [] : [`it recorded ${turns} turns, not ${expectedTurns}`]),
    ...reviewedOverlapsOf(task)
      .filter((line) => !shown.has(line))
      .map((line) => `nothing shows this line that was reviewed as shown: ${line}`)
  ]
}

/** Not the search's own limit, so that raising that one fails here. */
const SHORTEST_KNOWN_LINE = 16
const letters = (line) => line.replaceAll(/[^A-Za-z0-9]/g, '').length

/** Plants each held-out line alone. A search that finds nothing would prove nothing without them. */
function missedLines(task) {
  const { hiddenChecks, standinEdits } = task
  const kept = new Set([
    ...reviewedOverlapsOf(task),
    ...standinEdits.solve.flatMap(({ oldText = '' }) =>
      oldText.split('\n').map((line) => line.trim())
    )
  ])
  const heldOut = [
    task.canary,
    ...[
      ...hiddenChecks.map(({ content }) => content),
      ...standinEdits.solve.map(({ content, newText }) => newText ?? content)
    ].flatMap((content) => content.split('\n').map((line) => line.trim()))
  ].filter((line) => letters(line) >= SHORTEST_KNOWN_LINE && !kept.has(line))
  return {
    planted: heldOut.length,
    missed: heldOut.filter((line) =>
      [`before\n${line}\nafter`, JSON.stringify(`before\n${line}\nafter`)].some(
        (text) => heldOutAnswersIn(task, text).length === 0
      )
    )
  }
}

/** Puts one hidden test title into the prompt and into a public check, and runs the task that way. */
async function missedSources(task, { runner, signInFolder, folder }) {
  const title = task.hiddenChecks[0].content.split('\n').find((line) => line.startsWith('test('))
  const [{ name }] = task.publicChecks
  await copySnapshot(runner.snapshots.get(task.taskId), folder)
  await appendFile(path.join(folder, CHECK_FOLDER, name), `// ${title}\n`)
  const { parts } = await payloadOf(
    { ...task, prompt: `${task.prompt}\n${title}` },
    LIVE_HARNESSES[0],
    { runner: { ...runner, snapshots: new Map([[task.taskId, folder]]) }, signInFolder }
  )
  const leaks = leaksIn(task, parts)
  return ['prompt 1', path.join('workspace', CHECK_FOLDER, name)].filter(
    (source) => !leaks.includes(`${source} shows a line of a hidden check: ${title}`)
  )
}

function report(name, problems) {
  console.log(`${problems.length === 0 ? 'ok' : 'FAILED'} ${name}`)
  for (const problem of problems) {
    console.log(`  ${problem}`)
    process.exitCode = 1
  }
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
      const size = payload.parts.reduce((total, [, text]) => total + text.length, 0)
      report(
        `${task.taskId} ${harness} (${payload.turns} prompts, ${size} characters)`,
        problemsWith(task, payload)
      )
    }
    const { planted, missed } = missedLines(task)
    const folder = path.join(root, 'leaking', task.taskId)
    const sources = await missedSources(task, { runner, signInFolder, folder })
    report(`${task.taskId} planted leaks (${planted} lines, 2 sources)`, [
      ...missed.map((line) => `the search misses ${line}`),
      ...sources.map((source) => `the search misses a hidden test in ${source}`)
    ])
  }
  if (values.baseline) {
    const text = await readFile(values.baseline, 'utf8')
    report(
      `baseline (${text.length} characters)`,
      tasks.flatMap((task) => leaksIn(task, [['it', text]]))
    )
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
