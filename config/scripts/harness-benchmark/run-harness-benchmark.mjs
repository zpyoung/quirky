import { mkdir, rename, writeFile } from 'node:fs/promises'
import { constants } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { defaultArms, parseArm } from './arms/arm-registry.mjs'
import { runHarnessBenchmark } from './harness-benchmark.mjs'
import { buildReport, formatReport } from './run-report.mjs'

const USAGE = `Usage: node config/scripts/harness-benchmark/run-harness-benchmark.mjs [options]

  --standin                       Use scripted replies. Free, and not a measure of agent quality.
  --live                          Let arms use a paid model. Needs --max-cost-usd.
  --max-cost-usd <dollars>        Never start an attempt that could take live spending past this.
  --arm <id>=<harness>:<model>@<effort>
                                  Repeat for each arm. The harnesses are pi-bolt, claude-code,
                                  codex and pi-bolt-scripted.
  --sign-in <harness>=<folder>    A folder that holds only that harness's sign-in.
  --binary <harness>=<file>       The program to run instead of the one on PATH.
  --price <harness>=<input>,<cached input>,<output>
                                  Dollars per million tokens, for a harness that reports no cost.
  --task <id>                     Repeat to run only some tasks.
  --repetitions <count>           3 by default.
  --seed <number>                 Decides the order of the attempts. 1 by default.
  --run-id <name>                 A name for this run.
  --cache <folder>                Where to keep pinned revisions that this checkout lacks.
  --out <folder>                  Where to write the records, after each attempt, and the report.`

function pairsOf(option, texts = []) {
  return Object.fromEntries(
    texts.map((text) => {
      const separator = text.indexOf('=')
      if (separator < 1 || separator === text.length - 1) {
        throw new Error(`--${option} needs <harness>=<value>, not "${text}"`)
      }
      return [text.slice(0, separator), text.slice(separator + 1)]
    })
  )
}

function numberOf(option, text, { isWhole = false } = {}) {
  const value = Number(text)
  if (!(value >= 0) || value === Infinity || (isWhole && !Number.isSafeInteger(value))) {
    throw new Error(`--${option} needs a ${isWhole ? 'whole ' : ''}number, not "${text}"`)
  }
  return value
}

function pricesOf(text) {
  const parts = text.split(',').map((part) => numberOf('price', part))
  if (parts.length !== 3) {
    throw new Error('--price needs three numbers: input, cached input and output')
  }
  const [input, cachedInput, output] = parts
  return { input, cachedInput, output }
}

function readOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      standin: { type: 'boolean', default: false },
      live: { type: 'boolean', default: false },
      'max-cost-usd': { type: 'string' },
      arm: { type: 'string', multiple: true },
      'sign-in': { type: 'string', multiple: true },
      binary: { type: 'string', multiple: true },
      price: { type: 'string', multiple: true },
      task: { type: 'string', multiple: true },
      repetitions: { type: 'string', default: '3' },
      seed: { type: 'string', default: '1' },
      'run-id': { type: 'string', default: `run-${Date.now()}` },
      cache: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', default: false }
    }
  })
  if (values.help) {
    return null
  }
  if (values.live && values['max-cost-usd'] === undefined) {
    throw new Error('--live needs --max-cost-usd')
  }
  const added = (values.arm ?? []).map(parseArm)
  const isReplacingDefaults = added.length > 0 && !values.standin
  return {
    out: values.out,
    benchmark: {
      arms: isReplacingDefaults ? added : [...defaultArms(values), ...added],
      live: values.live,
      maxCostUsd: values.live ? numberOf('max-cost-usd', values['max-cost-usd']) : null,
      signInFolders: pairsOf('sign-in', values['sign-in']),
      binaries: pairsOf('binary', values.binary),
      prices: Object.fromEntries(
        Object.entries(pairsOf('price', values.price)).map(([harness, text]) => [
          harness,
          pricesOf(text)
        ])
      ),
      taskIds: values.task,
      repetitions: numberOf('repetitions', values.repetitions, { isWhole: true }),
      seed: numberOf('seed', values.seed, { isWhole: true }),
      runId: values['run-id'],
      cacheFolder: values.cache ? path.resolve(values.cache) : undefined
    }
  }
}

/** Replaces the file in one step, so that a crash cannot leave half of it. */
async function saveJson(file, value) {
  await writeFile(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`)
  await rename(`${file}.tmp`, file)
}

/** Workers run in groups of their own, so they would outlive a runner that just ended. */
function cancelOnSignal() {
  const cancellation = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      console.error('Stopping the current attempt. What has run so far will be reported.')
      process.exitCode ??= 128 + constants.signals[signal]
      cancellation.abort()
    })
  }
  // A closed terminal cannot show this either, which must not end the runner early
  process.stdout.on('error', () => {})
  process.stderr.on('error', () => {})
  return cancellation.signal
}

async function runAndReport({ out, benchmark }) {
  if (out) {
    await mkdir(out, { recursive: true })
  }
  let runRecords = null
  try {
    await runHarnessBenchmark({
      ...benchmark,
      signal: cancelOnSignal(),
      async onAttempt({ armId, taskId, repetition, status, reason }, soFar) {
        runRecords = soFar
        if (status !== 'unavailable') {
          console.error(
            `${armId} ${taskId} ${repetition}: ${status}${reason ? ` (${reason})` : ''}`
          )
        }
        if (out) {
          await saveJson(path.join(out, 'run-records.json'), soFar)
        }
      }
    })
  } finally {
    if (runRecords) {
      const report = buildReport(runRecords)
      if (out) {
        await saveJson(path.join(out, 'report.json'), report)
      }
      console.log(formatReport(report))
    }
  }
}

const options = readOptions(process.argv.slice(2))
if (options) {
  await runAndReport(options)
} else {
  console.log(USAGE)
}
