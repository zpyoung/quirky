// Gives the same tasks to a chat with reports never, on request and automatic, and compares what a
// person gets. A scripted agent is free and says nothing about how well a real one decides; `--live`
// asks a real one, spends money, and is only ever started by a person.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { summarizeBenchmarkSamples } from '../benchmark-sample-summary.mjs'
import { readMeasuredTool, runAttempt } from './card-comparison-attempt.mjs'
import { readLiveOptions } from './card-comparison-live-options.mjs'
import {
  ARMS,
  brokenRules,
  changedOutcomes,
  changedSubject,
  highestHiddenRate,
  reasonsToStayOptIn,
  summarize,
  withoutZeros
} from './card-comparison-summary.mjs'
import { COMPARISON_TASKS } from './card-comparison-tasks.mjs'
import { loadHost, shippedExtension } from './harness-bridge-host.mjs'
import { readVersions } from './probe-run.mjs'

const LANES = 3
const TIMED_TASK = 'review.v1, asked for'

const NOT_MEASURED = [
  'whether a real model shows a card when it should, reads prose as well as the script does, or decides better with a card',
  'whether people understand, find or use a card more easily than prose, with or without a screen reader',
  'tokens as a provider counts and caches them; the estimate is bytes / 4',
  'a macOS build'
]

/** Runs `jobs` on several hosts, since the test host keeps one set of open databases for each. */
async function inLanes(command, folder, jobs, onDone) {
  const waiting = [...jobs.entries()]
  const results = []
  await Promise.all(
    Array.from({ length: Math.min(LANES, jobs.length) }, async (_, lane) => {
      const own = path.join(folder, `host-${lane}`)
      mkdirSync(own)
      const host = await loadHost(own)
      const extension = await shippedExtension(host)
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const [index, job] = next
        results[index] = await runAttempt({ host, command, extension, ...job })
        onDone?.(results[index])
      }
    })
  )
  return results
}

/** One at a time, so nothing else on the machine is ours. */
async function timeArms(command, folder, repetitions) {
  const own = path.join(folder, 'timed')
  mkdirSync(own)
  const host = await loadHost(own)
  const extension = await shippedExtension(host)
  const task = COMPARISON_TASKS.find(({ id }) => id === TIMED_TASK)
  const samples = Object.fromEntries(ARMS.map((arm) => [arm, []]))
  for (let repetition = 0; repetition < repetitions; repetition += 1) {
    for (const cards of ARMS) {
      const { milliseconds } = await runAttempt({ host, command, extension, task, cards })
      samples[cards].push(milliseconds)
    }
  }
  return {
    tool: await readMeasuredTool({ host, command, extension }),
    time: {
      task: TIMED_TASK,
      what: 'milliseconds that both turns of the task took, with an agent that answers at once',
      ...Object.fromEntries(ARMS.map((arm) => [arm, summarizeBenchmarkSamples(samples[arm])]))
    }
  }
}

async function compareScripted(command, repetitions) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-cards-'))
  try {
    const jobs = COMPARISON_TASKS.flatMap((task) => ARMS.map((cards) => ({ task, cards })))
    const attempts = await inLanes(command, folder, jobs)
    const { tool, time } = await timeArms(command, folder, repetitions)
    const { piBoltVersion, piVersion, platform } = await readVersions(command)
    const tasks = COMPARISON_TASKS.length
    return {
      piBoltVersion,
      piVersion,
      platform,
      tool,
      agent: 'scripted; it reads prose without a mistake',
      model: 'stand-in',
      settings: { modules: ['present'], cards: ARMS, contextWindow: 200_000 },
      sample: {
        tasks,
        attemptsForEach: 1,
        why: 'each task is a case picked by hand, and the script repeats itself exactly',
        // As if the tasks were a random sample, which they are not.
        highestRateThatZeroOfTheseCouldHide: highestHiddenRate(tasks)
      },
      ...summarize(attempts),
      time,
      automaticStaysOptIn: reasonsToStayOptIn({ isLive: false, attempts }),
      notMeasured: NOT_MEASURED,
      attempts
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

const TOTALS = [
  ['right at the first attempt', ({ rightAtFirst, attempts }) => `${rightAtFirst} of ${attempts}`],
  ['corrections', ({ corrections }) => corrections],
  ['excluded items done', ({ excludedItemsDone }) => excludedItemsDone],
  [
    'acted on code that had changed, without asking',
    ({ actedOnChangedCode }) => actedOnChangedCode
  ],
  ['cards shown', ({ cardsShown }) => cardsShown],
  [
    'calls of present, malformed',
    ({ presentCalls, malformedCalls }) => `${presentCalls}, ${malformedCalls}`
  ],
  ['turns nobody asked for', ({ extraTurns }) => extraTurns],
  ['answers taken twice', ({ answersTakenTwice }) => answersTakenTwice],
  ['approval bypasses', ({ approvalBypasses }) => approvalBypasses],
  ['request bytes', ({ requestBytes }) => requestBytes ?? 'not seen']
]

function print(comparison) {
  const { arms, time, againstText, automaticStaysOptIn, sample } = comparison
  for (const [name, read] of TOTALS) {
    console.log(`${name}: ${ARMS.map((arm) => `${arm} ${read(arms[arm])}`).join(' | ')}`)
  }
  if (time) {
    const show = ({ medianMs, minMs, maxMs, samples }) =>
      `${medianMs} (${minMs} to ${maxMs}, n=${samples})`
    console.log(
      `milliseconds for "${time.task}": ${ARMS.map((arm) => `${arm} ${show(time[arm])}`).join(' | ')}`
    )
  }
  for (const [arm, { rightAtFirst, corrections }] of Object.entries(againstText)) {
    const show = ({ better, worse, tasks, chance }) =>
      `better in ${better}, worse in ${worse} of ${tasks} tasks (p=${chance})`
    console.log(
      `${arm} against text: right at first ${show(rightAtFirst)}; corrections ${show(corrections)}`
    )
  }
  console.log(
    `${sample.tasks} tasks, ${sample.attemptsForEach} for each way.`,
    automaticStaysOptIn.length > 0
      ? `Automatic stays a choice: ${automaticStaysOptIn.join('; ')}.`
      : 'Automatic helped in this run.'
  )
}

const USAGE = `Usage:
  compare-cards-with-prose.mjs <pi-bolt program> [--repetitions <timed runs>] [--save <folder>] [--expect]
  compare-cards-with-prose.mjs <pi-bolt program> --live --max-cost-usd <n> --model <provider/model> \\
    --sign-in <folder> --out <file> [--attempt-usd <n>] [--effort <level>] [--repetitions <n>]`

async function runScripted(command, { repetitions, save, expect }) {
  const comparison = await compareScripted(command, Number(repetitions ?? 5))
  print(comparison)
  const name = `${comparison.piBoltVersion}-${comparison.platform}.json`
  if (save) {
    mkdirSync(path.resolve(save), { recursive: true })
    const saved = {
      ...comparison,
      attemptsLeaveOut: 'every field that is 0, false or empty',
      attempts: comparison.attempts.map(withoutZeros)
    }
    writeFileSync(path.join(path.resolve(save), name), `${JSON.stringify(saved, null, 2)}\n`)
  }
  const problems = brokenRules(comparison.attempts, COMPARISON_TASKS)
  if (expect) {
    const file = path.join(import.meta.dirname, 'card-comparison-results', name)
    const expected = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { attempts: [] }
    problems.push(
      ...changedSubject(expected, comparison).map(
        (part) => `${part}: not what the committed results were measured on; run again with --save`
      ),
      ...changedOutcomes(expected.attempts, comparison.attempts).map(
        (id) => `${id}: not as in the committed results`
      )
    )
  }
  problems.forEach((problem) => console.error(`✗ ${problem}`))
  return problems.length === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      save: { type: 'string' },
      expect: { type: 'boolean' },
      repetitions: { type: 'string' },
      live: { type: 'boolean' },
      'max-cost-usd': { type: 'string' },
      'attempt-usd': { type: 'string' },
      model: { type: 'string' },
      effort: { type: 'string' },
      'sign-in': { type: 'string' },
      out: { type: 'string' }
    }
  })
  const live = readLiveOptions(values)
  if (!positionals[0] || live.problem) {
    console.error(live.problem ? `${live.problem}\n${USAGE}` : USAGE)
    process.exit(2)
  }
  const command = path.resolve(positionals[0])
  if (live.options) {
    // It builds on the harness benchmark, which a scripted run does without.
    const { compareLive } = await import('./card-comparison-live.mjs')
    print(await compareLive(command, live.options))
  } else {
    process.exitCode = await runScripted(command, values)
  }
}
