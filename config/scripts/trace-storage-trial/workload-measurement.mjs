import { canonicalJson } from '../../../src/packages/plugin-sdk/canonical-json.js'
import { openStoredTrajectory } from './stored-trajectory.mjs'
import { readHistory } from './trial-expectations.mjs'
import { createProblemLog, foreignNames, judgeAnswer, judgeHistory } from './workload-problems.mjs'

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
  const { problems, note } = createProblemLog()
  const reported = new Set()
  const timed = async (work) => {
    const started = performance.now()
    const value = await work()
    return { value, ms: round(performance.now() - started) }
  }
  const phase = async (name, work) => {
    const before = instruments.cpuSeconds(engine)
    const result = await work()
    cpu[name] = round((cpu[name] ?? 0) + instruments.cpuSeconds(engine) - before)
    return result
  }
  let engine
  let store
  const start = async () => {
    engine = await open()
    store = await openStoredTrajectory(engine)
  }

  async function ask({ workload, name, expected, ask: question }, index, into) {
    let answer = { value: undefined, ms: 0 }
    let error = null
    try {
      answer = await timed(question)
    } catch (thrown) {
      error = thrown
    }
    const failure = judgeAnswer({
      workload,
      expected,
      actual: answer.value,
      error,
      foreign: foreign[index],
      unsupported
    })
    note(failure, workload, name, index)
    if (error && !failure) {
      reported.add(workload)
    } else {
      into?.push({ project: index, name, ms: answer.ms })
    }
  }

  async function checkHistory(index, expected, name) {
    const { scope } = projects[index]
    const { events } = await readHistory(store.reader(scope), scope)
    const actual = events.map(({ id, revision }) => [id, revision])
    note(judgeHistory({ expected, actual, foreign: foreign[index] }), 'history', name, index)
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
    const [first] = projects
    const reader = store.reader(first.scope)
    const [pattern] = Object.values(first.patterns)
    for (const [index, batch] of set.live.entries()) {
      let reading = null
      const { ms } = await timed(() => {
        // A person searches the history while the chat goes on. What the write waits for it counts.
        reading = index % schedule.readEvery === 0 ? reader.match(pattern) : null
        return accept(batch)
      })
      samples.liveWrites.push(ms)
      await reading
    }
  })
  if (canonicalJson(statuses) !== canonicalJson(set.statuses)) {
    note('wrongMatch', 'liveWrites', 'receipts', null)
  }

  const questions = projects.map((project) => questionsOf(project, store.reader(project.scope)))
  for (let pass = 0; pass < schedule.warmupPasses + schedule.measuredPasses; pass += 1) {
    for (const [index, own] of questions.entries()) {
      for (const question of own) {
        const into = pass < schedule.warmupPasses ? null : samples[question.workload]
        await phase(question.workload, () => ask(question, index, into))
      }
    }
  }
  for (const [index, { scope, ids }] of projects.entries()) {
    await checkHistory(index, ids, 'everything')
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

  await store.close()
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
  await checkHistory(0, oldest.ids.slice(-oldest.kept), 'after the retention limit')
  await phase('erase', async () => {
    once.eraseMs = (await timed(() => store.erase(erased.scope))).ms
  })
  await checkHistory(1, [], 'after an erase')
  for (let index = 2; index < projects.length; index += 1) {
    await checkHistory(index, projects[index].ids, 'after another project was erased')
  }
  const { held } = await store.coverage()
  const left = set.held - erased.ids.length - (oldest.ids.length - oldest.kept)
  if (held !== left) {
    note(held < left ? 'lostEvent' : 'wrongMatch', 'erase', 'count', null)
  }
  once.closeMs = (await timed(() => store.close())).ms
  return { version: engine.version, samples, once, cpu, problems, reported: [...reported] }
}
