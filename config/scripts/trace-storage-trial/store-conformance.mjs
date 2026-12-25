import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { projectTrajectory } from '../../../src/packages/plugin-sdk/trajectory.js'
import { TRAJECTORY_SCENARIOS } from '../../../src/packages/plugin-sdk/trajectory-fixtures.js'
import { canonicalJson } from '../../../src/packages/plugin-sdk/trajectory-canonical-json.js'
import { openStoredTrajectory } from './stored-trajectory.mjs'
import { TRIAL_PATTERNS, TRIAL_SCOPES } from './trial-corpus.mjs'
import { answersFor, batchesOf, readHistory } from './trial-expectations.mjs'

const ERASED_RUN = 'run-3'
const ERASED_SCOPE = TRIAL_SCOPES[2]
const ERASED_FOLDER = TRIAL_SCOPES[3]
const same = (left, right) => canonicalJson(left) === canonicalJson(right)
const byText = (values) => values.map(canonicalJson).sort()
const isScope = (scope) => (value) => value.project === scope.project && value.host === scope.host

function findDifference(expected, actual) {
  const index = expected.findIndex((value, at) => !same(value, actual[at] ?? null))
  return expected.length === actual.length && index === -1
    ? null
    : { expected: expected.length, actual: actual.length, firstDifferenceAt: index }
}

/** Records that aren't the scope's own answer but are another scope's. */
function leakedFrom(answers, scopeIndex, name, actual) {
  const own = new Set(answers[scopeIndex].matches[name].map(canonicalJson))
  const others = new Set(
    answers.flatMap(({ matches }, index) =>
      index === scopeIndex ? [] : matches[name].map(canonicalJson)
    )
  )
  return actual.map(canonicalJson).filter((match) => !own.has(match) && others.has(match)).length
}

/** Files that hold a text as is. A compressed copy isn't found, so this can only convict. */
export function filesHolding(folder, texts) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => {
      const bytes = readFileSync(file)
      return texts.some((text) => bytes.includes(text))
    })
    .map((file) => file.slice(folder.length + 1))
}

async function checkReads(store, answers) {
  const problems = { history: [], matches: [], grants: [] }
  for (const [index, { scope, events, matches }] of answers.entries()) {
    const reader = store.reader(scope)
    const history = await readHistory(reader, scope, 200)
    const difference = findDifference(events, history.events)
    if (difference) {
      problems.history.push({ scope, ...difference })
    } else if (!same(projectTrajectory(history.events), projectTrajectory(events))) {
      problems.history.push({ scope, graph: 'differs' })
    }
    const foreign = history.events.filter((event) => !isScope(scope)(event.scope)).length
    if (foreign > 0) {
      problems.grants.push({ scope, foreignEvents: foreign })
    }
    for (const [name, pattern] of Object.entries(TRIAL_PATTERNS)) {
      const actual = await reader.match(pattern)
      const wrong = findDifference(matches[name], actual)
      if (wrong) {
        problems.matches.push({ scope, pattern: name, ...wrong })
      }
      const leaked = leakedFrom(answers, index, name, actual)
      if (leaked > 0) {
        problems.grants.push({ scope, pattern: name, foreignMatches: leaked })
      }
    }
    for (const other of TRIAL_SCOPES.filter((candidate) => candidate !== scope)) {
      const refused = await reader.read({ ...other }).then(
        () => false,
        () => true
      )
      if (!refused) {
        problems.grants.push({ scope, readable: other })
      }
    }
  }
  return problems
}

async function checkScenarios(openEngine) {
  const problems = []
  for (const { name, deliveries, receipts, graph } of TRAJECTORY_SCENARIOS) {
    const store = await openStoredTrajectory(
      await openEngine(`scenario-${problems.length}-${name}`)
    )
    try {
      const statuses = (await store.accept(deliveries)).map(({ status }) => status)
      const { project, host } = deliveries[0].scope
      const history = await readHistory(store.reader({ project, host }), { project, host }, 3)
      if (!same(statuses, receipts) || !same(projectTrajectory(history.events), graph)) {
        problems.push({ scenario: name })
      }
    } finally {
      await store.close()
    }
  }
  return problems
}

/** Whether the engine itself hides another project's rows, without the adapter's own filter. */
async function probeEngineGrants(openEngine, answers) {
  const engine = await openEngine('grants')
  const store = await openStoredTrajectory(engine)
  try {
    if (!engine.queryAs) {
      return null
    }
    await store.accept(answers.flatMap(({ events }) => events.slice(0, 5)))
    const problems = []
    for (const scope of TRIAL_SCOPES) {
      const rows = await engine.queryAs(scope)(
        `select distinct project, host from ${engine.tables.events}`
      )
      if (rows.length !== 1 || !isScope(scope)(rows[0])) {
        problems.push({ scope, visible: rows.length })
      }
    }
    return { status: problems.length === 0 ? 'works' : 'wrong', problems }
  } finally {
    await store.close()
  }
}

function withoutScope({ events, missing }, erased) {
  return {
    events: events.map((held, index) => (TRIAL_SCOPES[index] === erased ? [] : held)),
    missing: missing.filter((hole) => !isScope(erased)(hole))
  }
}

/** The answers after erasing a run, then a project, then a folder workspace. */
function eraseExpectations(answers, missing) {
  const afterRun = answers.map(({ scope, events }) =>
    scope === TRIAL_SCOPES[0] ? events.filter((event) => event.scope.run !== ERASED_RUN) : events
  )
  const run = { events: afterRun, missing }
  const project = withoutScope(run, ERASED_SCOPE)
  const folder = withoutScope(project, ERASED_FOLDER)
  return [run, project, folder].map((left) => ({
    answers: answersFor(left.events, left.missing),
    missing: left.missing
  }))
}

/** Every identifier here belongs to the erased data alone. */
function erasedTexts(answers) {
  const operations = answers[0].events
    .filter((event) => event.scope.run === ERASED_RUN)
    .flatMap((event) => event.recovery?.operation ?? [])
    .filter((operation) => operation.startsWith('fp-'))
  return [ERASED_SCOPE.project, ...new Set(operations)]
}

async function checkErased(store, expected, after) {
  const { history, matches, grants } = await checkReads(store, expected.answers)
  const { missing } = await store.coverage()
  return [
    ...[...history, ...matches, ...grants].map((problem) => ({ ...problem, after })),
    ...(same(byText(missing), byText(expected.missing)) ? [] : [{ coverage: 'differs', after }])
  ]
}

/**
 * Runs each gate that one candidate can answer alone. `openEngine(name)` opens the store folder of
 * that name, creating it first, and `folderOf(name)` is where its files are.
 */
export async function checkConformance({ openEngine, folderOf, deliveries, reference }) {
  const gates = {}
  const gate = (name, problems) => {
    gates[name] = { passed: problems.length === 0, problems: problems.slice(0, 5) }
  }
  const { answers, coverage } = reference
  let engine = await openEngine('corpus')
  let store = await openStoredTrajectory(engine)
  const version = engine.version
  try {
    const receipts = []
    for (const batch of batchesOf(deliveries)) {
      receipts.push(...(await store.accept(batch)))
    }
    const wrongReceipts = findDifference(reference.receipts, receipts)
    const actual = await store.coverage()
    const reads = await checkReads(store, answers)

    const scope = TRIAL_SCOPES[0]
    const { cursor } = await readHistory(store.reader(scope), scope)
    await store.close()
    engine = await openEngine('corpus')
    store = await openStoredTrajectory(engine)
    const reopened = await checkReads(store, answers)
    const last = answers[0].events.at(-1)
    const [revised] = await store.accept([{ ...last, revision: last.revision + 1 }])
    const continued = await store.reader(scope).read({ ...scope, cursor })
    const continues =
      revised.status === 'revised' &&
      continued.events?.length === 1 &&
      continued.events[0].id === last.id
    const [withoutRun, withoutProject, withoutFolder] = eraseExpectations(
      answers.map((answer, index) =>
        index === 0
          ? { ...answer, events: [...answer.events.slice(0, -1), ...(continued.events ?? [])] }
          : answer
      ),
      coverage.missing
    )

    const texts = erasedTexts(answers)
    const holding = filesHolding(folderOf('corpus'), texts)
    await store.erase({ ...scope, run: ERASED_RUN })
    const afterRun = await checkErased(store, withoutRun, 'erasing a run')
    await store.erase(ERASED_SCOPE)
    await store.close()
    // Before any read, because a read names the erased project again.
    const residue = filesHolding(folderOf('corpus'), texts)
    engine = await openEngine('corpus')
    store = await openStoredTrajectory(engine)
    const afterReopen = await checkErased(store, withoutProject, 'erasing a project and reopening')
    await store.erase(ERASED_FOLDER)
    const afterFolder = await checkErased(store, withoutFolder, 'erasing a folder')

    gate('receipts', [
      ...(wrongReceipts ? [wrongReceipts] : []),
      ...(await checkScenarios(openEngine))
    ])
    gate('history', [
      ...reads.history,
      ...reopened.history.map((problem) => ({ ...problem, after: 'reopen' })),
      ...(continues ? [] : [{ cursor: 'does not continue after reopening' }])
    ])
    gate(
      'coverage',
      same(
        { ...actual, missing: byText(actual.missing) },
        { ...coverage, missing: byText(coverage.missing) }
      )
        ? []
        : [
            {
              expected: { ...coverage, missing: coverage.missing.length },
              actual: { ...actual, missing: actual.missing.length }
            }
          ]
    )
    gate('matches', [...reads.matches, ...reopened.matches])
    gate('grants', [...reads.grants, ...reopened.grants])
    gate('erase', [...afterRun, ...afterReopen, ...afterFolder])
    gate(
      'erasedText',
      residue.map((file) => ({ file }))
    )
    // Zero means the files are compressed, so a pass proves less.
    gates.erasedText.filesHoldingTheTextBefore = holding.length
    return {
      version,
      gates,
      operations: {
        engineGrants: await probeEngineGrants(openEngine, answers),
        trajectoryOperator: (await engine.probeTrajectoryOperator?.()) ?? null
      }
    }
  } finally {
    await store.close().catch(() => {})
  }
}
