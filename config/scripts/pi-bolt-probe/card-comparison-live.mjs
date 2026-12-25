// The paid half of the comparison. It asks a real, signed-in agent the tasks that need no script,
// and stops before the next attempt could pass the ceiling.

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openCostLedger } from '../harness-benchmark/harness-benchmark.mjs'
import { usdCost } from '../harness-benchmark/arms/harness-arm.mjs'
import { watchForTraces } from '../harness-benchmark/sign-in-folder-traces.mjs'
import { readMeasuredTool, runAttempt } from './card-comparison-attempt.mjs'
import { ARMS, reasonsToStayOptIn, summarize } from './card-comparison-summary.mjs'
import { COMPARISON_TASKS } from './card-comparison-tasks.mjs'
import { loadHost, shippedExtension } from './harness-bridge-host.mjs'
import { readVersions } from './probe-run.mjs'

const LIVE_TASKS = COMPARISON_TASKS.filter(({ isScripted }) => !isScripted)
const TURN_LIMIT_MS = 5 * 60_000
/** No shell and no network; `write` still reaches any file this user may write. */
const TOOLS = ['read', 'grep', 'find', 'ls', 'write', 'present']
const DEFAULT_ATTEMPT_USD = 0.25
const PLAIN_ARGUMENT = /^[A-Za-z0-9][A-Za-z0-9:._/@-]*$/

const positive = (text) => (Number(text) > 0 && Number.isFinite(Number(text)) ? Number(text) : null)

/** `{ options }` for a paid run, `{ problem }` for half of one, and neither for a scripted run. */
export function readLiveOptions(values) {
  const { live, model, effort = 'medium', out } = values
  const signIn = values['sign-in']
  if (!live) {
    const stray = ['max-cost-usd', 'attempt-usd', 'model', 'effort', 'sign-in', 'out'].find(
      (name) => values[name] !== undefined
    )
    return stray ? { problem: `--${stray} is only for a paid run, which needs --live` } : {}
  }
  const maxCostUsd = positive(values['max-cost-usd'])
  const attemptUsd = positive(values['attempt-usd'] ?? DEFAULT_ATTEMPT_USD)
  const repetitions = positive(values.repetitions ?? 3)
  if (!maxCostUsd) {
    return { problem: 'A paid run needs --max-cost-usd, the most it may cost' }
  }
  if (!attemptUsd || attemptUsd > maxCostUsd || !Number.isInteger(repetitions)) {
    return { problem: '--max-cost-usd has to cover at least one attempt' }
  }
  if (!model || !signIn || !out || ![model, effort].every((each) => PLAIN_ARGUMENT.test(each))) {
    return { problem: 'A paid run needs --model, --sign-in and --out' }
  }
  return {
    options: { maxCostUsd, attemptUsd, repetitions, model, effort, signIn, out }
  }
}

function sessionFiles(folder) {
  try {
    return readdirSync(path.join(folder, 'sessions'), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
      .map((entry) => path.join(entry.parentPath, entry.name))
  } catch (error) {
    if (error.code === 'ENOENT') {
      return []
    }
    throw error
  }
}

/** What the conversations that were not there before hold. A line may be half written. */
function messagesIn(folder, before) {
  return sessionFiles(folder)
    .filter((file) => !before.has(file))
    .flatMap((file) => readFileSync(file, 'utf8').split('\n'))
    .flatMap((line) => {
      try {
        const { message } = JSON.parse(line)
        return message ? [message] : []
      } catch {
        return []
      }
    })
}

const isAnswer = ({ role }) => role === 'assistant'
const answersIn = (folder, before) => messagesIn(folder, before).filter(isAnswer)
const spentOn = (answers) => answers.reduce((sum, { usage }) => sum + (usage?.cost?.total ?? 0), 0)

function readMessages(messages) {
  const answers = messages.filter(isAnswer)
  const calls = answers.flatMap(({ content }) =>
    Array.isArray(content) ? content.filter(({ type }) => type === 'toolCall') : []
  )
  const tokens = (kind) => answers.reduce((sum, { usage }) => sum + (usage?.[kind] ?? 0), 0)
  return {
    presentCalls: calls.filter(({ name }) => name === 'present').length,
    malformedCalls: messages.filter(
      ({ role, toolName, isError }) => role === 'toolResult' && toolName === 'present' && isError
    ).length,
    modelAnswers: answers.length,
    tokens: Object.fromEntries(
      ['input', 'output', 'cacheRead', 'cacheWrite'].map((kind) => [kind, tokens(kind)])
    ),
    modelsServed: [...new Set(answers.map((each) => each.responseModel ?? each.model))]
  }
}

/** Every task in every arm, over and over; the arms take turns at going first. */
export const plannedAttempts = (repetitions) =>
  Array.from({ length: repetitions }, (_, repetition) =>
    LIVE_TASKS.flatMap((task, index) =>
      ARMS.map((_arm, place) => ({
        task,
        repetition: repetition + 1,
        cards: ARMS[(place + index + repetition) % ARMS.length]
      }))
    )
  ).flat()

async function paidAttempt({ options, signIn, ...attempt }) {
  const { attemptUsd } = options
  const before = new Set(sessionFiles(signIn.folder))
  const removeTraces = await watchForTraces(signIn.folder, ['sessions'])
  let lookedAt = 0
  const check = async () => {
    if (Date.now() - lookedAt < 1000) {
      return
    }
    lookedAt = Date.now()
    if (spentOn(answersIn(signIn.folder, before)) > attemptUsd) {
      throw new Error('attempt-budget')
    }
  }
  const { task, cards, repetition } = attempt
  try {
    let outcome
    try {
      const patience = { limitMs: TURN_LIMIT_MS, check }
      outcome = await runAttempt({ ...attempt, signIn, patience })
    } catch (error) {
      const failure = error.message === 'attempt-budget' ? 'attempt-budget' : 'not-finished'
      outcome = { task: task.id, group: task.group, cards, failure }
    }
    const messages = messagesIn(signIn.folder, before)
    const answers = messages.filter(isAnswer)
    const isWhole =
      !outcome.failure &&
      answers.length > 0 &&
      answers.every(({ usage }) => typeof usage?.cost?.total === 'number')
    const cost = usdCost(spentOn(answers), isWhole ? 'reported' : 'partial')
    return { ...outcome, repetition, cost, ...readMessages(messages) }
  } finally {
    await removeTraces()
  }
}

function save(file, comparison) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(`${file}.part`, `${JSON.stringify(comparison, null, 2)}\n`)
  renameSync(`${file}.part`, file)
}

export async function compareLive(command, options) {
  const { maxCostUsd, attemptUsd, repetitions, model, effort } = options
  const signIn = {
    folder: path.resolve(options.signIn),
    args: ['--model', model, '--thinking', effort, '--tools', TOOLS.join(',')]
  }
  if (!statSync(signIn.folder).isDirectory()) {
    throw new Error('--sign-in has to be a folder')
  }
  const planned = plannedAttempts(repetitions)
  const versions = await readVersions(command)
  const ledger = openCostLedger(maxCostUsd)
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-cards-live-'))
  const attempts = []
  let tool
  let isStopped = false
  const stop = () => (isStopped = true)
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const comparison = () => ({
    ...versions,
    tool,
    agent: 'live',
    model,
    settings: { effort, tools: TOOLS, cards: ARMS },
    costLimit: { maxCostUsd, attemptUsd },
    sample: { tasks: LIVE_TASKS.length, attemptsForEach: repetitions, planned: planned.length },
    ...summarize(attempts),
    automaticStaysOptIn: [
      ...reasonsToStayOptIn({ isLive: true, maxCostUsd, attempts }),
      ...(attempts.length < planned.length ? ['the run did not reach every attempt'] : [])
    ],
    notMeasured: [
      'whether people understand or use a card more easily than prose: the person was scripted'
    ],
    attempts
  })
  try {
    const host = await loadHost(folder)
    const extension = await shippedExtension(host)
    tool = await readMeasuredTool({ host, command, extension })
    console.log(`${planned.length} attempts of at most $${attemptUsd}, $${maxCostUsd} in all`)
    for (const attempt of planned) {
      if (isStopped || !ledger.canAfford(attemptUsd)) {
        break
      }
      const outcome = await paidAttempt({ options, signIn, host, command, extension, ...attempt })
      ledger.settle(outcome.cost, attemptUsd)
      attempts.push(outcome)
      save(path.resolve(options.out), comparison())
      console.log(
        `${attempts.length}/${planned.length} ${outcome.task} (${outcome.cards}) ${outcome.failure ?? 'finished'}`
      )
    }
    return comparison()
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}
