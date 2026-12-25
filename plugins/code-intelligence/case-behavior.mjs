// Compares the two versions of each evaluation case, for reviewers who get the answer as a record.
// Run by the standalone kit workflow, which makes the committed records again.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { loadIndex } from './repository-slice.mjs'

const [reportPath, repository, casesPath] = process.argv.slice(2)
if (!repository) {
  throw new Error('Usage: node case-behavior.mjs <records.json> <repository> [cases.json]')
}

const COMMITTED = 'plugins/evaluations/src/seeds/behavior-records.json'
/** Every record goes into the instructions of a reviewer. */
const MAX_CHARACTERS = 48_000
const MOST_CHANGES = 60
const BASE_COMMIT = 'b'.repeat(40)

const git = (...args) =>
  execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim()

/** The cases and the shape of a record belong to the Evaluations plugin, which is built alone. */
async function loadEvaluations(scratch) {
  const outfile = join(scratch, 'evaluations.mjs')
  await build({
    stdin: {
      contents: `
        export { contentDigest, evaluationCaseSchema } from './src/dataset/evaluation-case'
        export { behaviorPlanSchema } from './src/reviews/behavior-plan'
        export { BEHAVIOR_CASES } from './src/seeds/behavior-cases'`,
      resolveDir: join(repository, 'plugins/evaluations'),
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile
  })
  return import(pathToFileURL(outfile).href)
}

/** The files on each side. Nothing else of a case is ever read here, so no answer can get through. */
function sidesOf({ base, change }) {
  if (base.kind !== 'files' || change?.kind !== 'files') {
    return null
  }
  const before = Object.fromEntries(base.files.map(({ path, text }) => [path, text]))
  const edited = change.files.map(({ path, text }) => [path, text])
  const after = Object.fromEntries(
    Object.entries({ ...before, ...Object.fromEntries(edited) }).filter(([, text]) => text !== null)
  )
  return { before, after }
}

/** Without the IDs of two indexes that are gone, and without free text. */
function recordOf({ before: _before, after: _after, cursor: _cursor, gaps, ...answer }) {
  return { ...answer, gaps: gaps.map(({ detail: _detail, ...gap }) => gap) }
}

async function compare(index, directory, { before, after }) {
  const host = index.sourceHost(after, { base: before })
  const { projectKey, workspaceId } = host
  const store = new index.IndexStore(index.openIndexDb(directory))
  const sessions = new index.RefreshSessions(store)
  const observations = index.openObservations(directory)
  const mappings = index.openMappings(directory)
  const call = async (name, input) => {
    const request = { method: 'call', projectKey, name, input }
    const answer = await index.runTool(host.context(directory), request, async () => ({
      store,
      sessions,
      observations,
      mappings
    }))
    assert.ok(answer.ok, JSON.stringify(answer))
    return answer.value
  }
  const refresh = async (operationId, source) => {
    let refreshed
    do {
      refreshed = await call('refresh_index', { operationId, workspaceId, ...source })
    } while (refreshed.status === 'building')
    assert.equal(refreshed.status, 'ready', JSON.stringify(refreshed))
    return { generationId: refreshed.generation.id }
  }
  const whole = async (question) => {
    const { cursor, ...joined } = await call('compare_behavior', question)
    for (let next = cursor; next !== null;) {
      const page = await call('compare_behavior', { ...question, cursor: next })
      assert.equal(page.status, joined.status, page.reason)
      joined.changes.push(...page.changes)
      next = page.cursor
    }
    assert.ok(['ok', 'partial', 'empty'].includes(joined.status), joined.reason)
    // A slower machine would stop at another place.
    assert.ok(!joined.limits.includes('time'), 'The comparison ran out of time')
    return { extractorVersion: joined.after.extractorVersion, answer: recordOf(joined) }
  }
  try {
    const sides = {
      before: await refresh('case-before', { tree: 'base', base: BASE_COMMIT }),
      after: await refresh('case-after', { tree: 'working' })
    }
    for (let changes = MOST_CHANGES; changes >= 1; changes = Math.floor(changes / 2)) {
      const compared = await whole({ ...sides, changes, quotes: false })
      if (JSON.stringify(compared.answer).length <= MAX_CHARACTERS) {
        return compared
      }
    }
    throw new Error(`Not even one change fits ${MAX_CHARACTERS} characters`)
  } finally {
    store.close()
    observations.close()
    mappings?.close()
  }
}

async function records(scratch) {
  const source = ['plugins/code-intelligence', 'plugins/evaluations/src', `:!${COMMITTED}`]
  assert.equal(git('status', '--porcelain', '--', ...source), '', 'The source has changes')
  const index = await loadIndex(scratch)
  const evaluations = await loadEvaluations(scratch)
  const cases = casesPath
    ? evaluations.evaluationCaseSchema.array().parse(JSON.parse(readFileSync(casesPath, 'utf8')))
    : evaluations.BEHAVIOR_CASES
  const versions = new Map()
  const entries = []
  for (const [at, { participant, facts }] of cases.entries()) {
    const sides = sidesOf(participant)
    assert.ok(sides, `${facts.title}: the case doesn't carry its own files`)
    const directory = join(scratch, `case-${at}`)
    mkdirSync(directory)
    const started = performance.now()
    const { answer, extractorVersion } = await compare(index, directory, sides).catch((error) => {
      throw new Error(`${facts.title}: ${error.message}`, { cause: error })
    })
    const preparedMs = Math.round(performance.now() - started)
    entries.push({ input: evaluations.contentDigest(participant), preparedMs, answer })
    versions.set(answer.comparer, extractorVersion)
    const size = JSON.stringify(answer).length
    console.log(
      `${facts.title}: ${answer.changes.length} of ${answer.total + omittedFrom(answer)} changes, ${answer.gaps.length} gaps, ${size} characters, ${preparedMs} ms`
    )
  }
  const [[comparer, extractorVersion]] = versions
  return evaluations.behaviorPlanSchema.shape.records.parse({
    comparer,
    extractorVersion,
    entries
  })
}

const omittedFrom = ({ omitted }) => omitted.high + omitted.medium + omitted.low
/** Preparation takes another time in each run. */
const untimed = ({ entries, ...rest }) => ({
  ...rest,
  entries: entries.map(({ preparedMs: _preparedMs, ...entry }) => entry)
})

/** One case in a line, so that a change shows which case it is about. */
function written({ commit, run, records: { comparer, extractorVersion, entries } }) {
  const about = [
    `"commit":${JSON.stringify(commit)}`,
    `"run":${JSON.stringify(run)}`,
    `"records":{"comparer":${JSON.stringify(comparer)}`,
    `"extractorVersion":${extractorVersion}`
  ]
  const lines = entries.map((entry) => JSON.stringify(entry))
  return `{${about.join(',')},"entries":[\n${lines.join(',\n')}\n]}}\n`
}

const scratch = mkdtempSync(join(tmpdir(), 'code-intelligence-cases-'))
try {
  const made = await records(scratch)
  const run = process.env.GITHUB_RUN_ID ?? null
  writeFileSync(reportPath, written({ commit: git('rev-parse', 'HEAD'), run, records: made }), {
    flag: 'wx'
  })
  if (!casesPath) {
    const committed = JSON.parse(readFileSync(join(repository, COMMITTED), 'utf8')).records
    try {
      assert.deepEqual(untimed(made), untimed(committed))
    } catch (error) {
      throw new Error(`The analyzer says something else now. Copy ${reportPath} to ${COMMITTED}.`, {
        cause: error
      })
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
