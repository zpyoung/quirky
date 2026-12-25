import { canonicalJson } from '../../../src/packages/plugin-sdk/canonical-json.js'
import { openStoredTrajectory } from './stored-trajectory.mjs'
import { readHistory } from './trial-expectations.mjs'
import {
  createProblemLog,
  foreignNames,
  historyOf,
  judgeAnswer,
  judgeHistory
} from './workload-problems.mjs'

const round = (value) => Math.round(value * 1000) / 1000

/** Asks all questions of every project in one pass, one after the other. */
function questionsOf(project, reader) {
  const { patterns, matches, sessions, pairs, costs } = project
  return [
    ...Object.entries(patterns).map(([name, pattern]) => ({
      workload: 'search',
      name,
      expected: matches[name],
      ask: () => reader.match(pattern)
    })),
    ...sessions.map(({ session, answer }) => ({
      workload: 'reconstruction',
      name: 'session',
      expected: answer,
      ask: () => reader.session(session)
    })),
    ...pairs.map(({ pair, answer }) => ({
      workload: 'diff',
      name: 'attempts',
      expected: answer,
      ask: () => reader.diff(...pair)
    })),
    { workload: 'costs', name: 'costs', expected: costs, ask: () => reader.costs() }
  ]
}

/**
 * Runs the six workloads once against one store and checks every answer. `open` opens the store's
 * folder, again after a close. `instruments` measures what the caller can see of it.
 */
export async function runWorkloads({ open, set, schedule, unsupported = {}, instruments }) {
  const { projects } = set
  const foreign = projects.map((_, index) => foreignNames(projects, index))
  const samples = {
    import: [],
    liveWrites: [],
    search: [],
    reconstruction: [],
    diff: [],
    costs: []
  }
  const once = {}
  const cpu = {}
  const memory = {}
  let trialRssMiB = 0
  const { problems, note } = createProblemLog()
  const reported = new Set()
  const timed = async (work) => {
    const started = performance.now()
    const value = await work()
    return { value, ms: round(performance.now() - started) }
  }
  /** Adds the largest memory since the last call to one part of the round. */
  const chargeMemory = (part) => {
    const { storeMiB, trialMiB } = instruments.takeMemory(engine)
    memory[part] = Math.max(memory[part] ?? 0, storeMiB)
    trialRssMiB = Math.max(trialRssMiB, trialMiB)
  }
  /** The part that pays for what happens between two phases. */
  let between = 'other'
  const phase = async (name, work, part = name) => {
    chargeMemory(between)
    const before = instruments.cpuSeconds(engine)
    const result = await work()
    cpu[name] = round((cpu[name] ?? 0) + instruments.cpuSeconds(engine) - before)
    chargeMemory(part)
    return result
  }
  let engine
  let store
  const start = async () => {
    engine = await open()
    store = await openStoredTrajectory(engine)
  }

  async function answerTo({ ask }) {
    try {
      return { ...(await timed(ask)), error: null }
    } catch (error) {
      return { value: undefined, ms: 0, error }
    }
  }

  function judge({ workload, name, expected, accepted }, index, { value, ms, error }, into) {
    const failure = judgeAnswer({
      name,
      expected,
      accepted,
      actual: value,
      error,
      foreign: foreign[index],
      unsupported
    })
    note(failure, workload, name, index, error)
    if (error && !failure) {
      reported.add(name)
    } else {
      into?.push({ project: index, name, ms })
    }
  }

  async function checkHistory(index, expected, name) {
    const { scope } = projects[index]
    const { events } = await readHistory(store.reader(scope), scope)
    const failure = judgeHistory({ expected, actual: historyOf(events), foreign: foreign[index] })
    note(failure, 'history', name, index)
  }

  once.openMs = (await timed(start)).ms
  const statuses = []
  const accept = async (batch) => {
    const receipts = await store.accept(batch)
    statuses.push(...receipts.map(({ status }) => status))
  }
  await phase('import', async () => {
    for (const batch of set.imported) {
      samples.import.push((await timed(() => accept(batch))).ms)
    }
  })
  await phase('maintenance', async () => {
    // What each store documents to do after a large import, so that its queries plan well.
    once.maintenanceMs = (await timed(() => engine.maintain())).ms
  })
  await phase('liveWrites', async () => {
    const { name, pattern, accepted } = set.searchWhileWriting
    const reader = store.reader(projects[0].scope)
    const search = { workload: 'liveWrites', name, ask: () => reader.match(pattern) }
    for (const [index, batch] of set.live.entries()) {
      let reading = null
      const { ms } = await timed(() => {
        // What the write waits for the search counts.
        reading = accepted[index] && answerTo(search)
        return accept(batch)
      })
      samples.liveWrites.push(ms)
      if (reading) {
        judge({ ...search, accepted: accepted[index] }, 0, await reading)
      }
    }
  })
  if (canonicalJson(statuses) !== canonicalJson(set.statuses)) {
    note('wrongMatch', 'liveWrites', 'receipts', null)
  }

  const questions = projects.flatMap((project, index) =>
    questionsOf(project, store.reader(project.scope)).map((question) => ({ ...question, index }))
  )
  const isDeclared = ({ name }) => name in unsupported
  async function askAll(asked, part) {
    for (let pass = 0; pass < schedule.warmupPasses + schedule.measuredPasses; pass += 1) {
      for (const question of asked) {
        const { workload, index } = question
        const answer = await phase(workload, () => answerTo(question), part)
        judge(question, index, answer, pass < schedule.warmupPasses ? null : samples[workload])
      }
    }
  }
  await askAll(questions.filter((question) => !isDeclared(question)))
  for (const [index, { scope, history }] of projects.entries()) {
    await checkHistory(index, history, 'everything')
    const other = projects[(index + 1) % projects.length].scope
    const refused = await store
      .reader(scope)
      .read({ ...other })
      .then(
        () => false,
        () => true
      )
    note(refused ? null : 'crossProjectLeak', 'history', 'another project', index)
  }
  // Last, because a server keeps the memory that a refused question took. A restart gives it back.
  const declared = questions.filter(isDeclared)
  if (declared.length > 0) {
    chargeMemory(between)
    between = 'declaredUnsupported'
    await askAll(declared, between)
  }

  chargeMemory(between)
  await store.close()
  between = 'other'
  once.diskBytes = instruments.diskBytes()
  once.reopenMs = (
    await timed(async () => {
      await start()
      await store.reader(projects[0].scope).match(Object.values(projects[0].patterns)[0])
    })
  ).ms
  const [oldest, erased] = projects
  await phase('retention', async () => {
    once.retentionMs = (await timed(() => store.keepNewest(oldest.scope, oldest.kept))).ms
  })
  await checkHistory(0, oldest.history.slice(-oldest.kept), 'after the retention limit')
  await phase('erase', async () => {
    once.eraseMs = (await timed(() => store.erase(erased.scope))).ms
  })
  await checkHistory(1, [], 'after an erase')
  for (let index = 2; index < projects.length; index += 1) {
    await checkHistory(index, projects[index].history, 'after another project was erased')
  }
  const { held } = await store.coverage()
  const left = set.held - erased.history.length - (oldest.history.length - oldest.kept)
  if (held !== left) {
    note(held < left ? 'lostEvent' : 'wrongMatch', 'erase', 'count', null)
  }
  chargeMemory(between)
  once.closeMs = (await timed(() => store.close())).ms
  return {
    version: engine.version,
    samples,
    once,
    cpu,
    memory,
    trialRssMiB,
    problems,
    reported: [...reported]
  }
}
