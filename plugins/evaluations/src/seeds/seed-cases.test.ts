import { afterEach, expect, it } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import { verifyCase } from '../dataset/case-verification'
import { runHiddenTests } from '../dataset/hidden-test-run'
import { SEED_CASES } from './seed-cases'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

async function open() {
  const datasets = await openDatasetFixture()
  cleanups.push(() => datasets.db.close())
  return datasets
}

it.each(SEED_CASES.map((seed) => [`${seed.facts.title} (${seed.facts.label})`, seed] as const))(
  'proves %s',
  async (_name, { facts, participant, answers }) => {
    const { workspaces, repositories } = await open()
    const checks = await verifyCase(
      { facts, body: { participant, answers } },
      workspaces,
      repositories
    )
    expect(checks.filter(({ passed }) => !passed)).toEqual([])
    expect(checks.map(({ part }) => part)).toContain(
      facts.label === 'defect' ? 'defect' : 'control'
    )
  }
)

it('accepts any fix of the stale completion that behaves, and nothing else', async () => {
  const { workspaces, repositories } = await open()
  const seed = SEED_CASES.find(
    ({ facts }) => facts.label === 'defect' && facts.family.startsWith('issue-1012')
  )
  if (!seed) {
    throw new Error('Expected the seed')
  }
  const submit = (files: { path: string; text: string }[]) =>
    workspaces.withEvaluatorDirectory((directory) =>
      runHiddenTests(
        directory,
        seed.participant,
        seed.answers,
        { kind: 'files', files },
        repositories
      )
    )
  const rememberedVisit = `const visits = new WeakMap()
export async function checkStage(store, runCheck) {
  const { id, status, stages, position } = store.current() ?? {}
  if (status !== 'running') return 'no-active-run'
  const done = visits.get(store) ?? new Set()
  visits.set(store, done)
  const visit = id + '/' + position
  if (!(await runCheck(stages[position]))) return 'failed'
  const { id: nowId, position: nowAt } = store.current()
  if (done.has(visit) || visit !== nowId + '/' + nowAt) return 'late'
  done.add(visit)
  store.advance()
  return 'advanced'
}
`
  const guardedStore = [
    {
      path: 'src/run-store.js',
      text: `let started = 0
export function createRunStore() {
  let run = null
  return {
    start(stages) {
      run = { id: ++started, stages, position: 0, status: 'running' }
      return run.id
    },
    current: () => run && { ...run },
    advance(id, position) {
      if (run.id !== id || run.position !== position) return false
      run.position += 1
      if (run.position === run.stages.length) run.status = 'completed'
      return true
    }
  }
}
`
    },
    {
      path: 'src/stage-gate.js',
      text: `export const checkStage = async (store, runCheck) => {
  const run = store.current()
  if (run?.status !== 'running') return 'no-active-run'
  const passed = await runCheck(run.stages[run.position])
  return passed && store.advance(run.id, run.position) ? 'advanced' : 'unchanged'
}
`
    }
  ]
  const neverAdvances = "export const checkStage = async () => 'superseded'\n"
  expect(await submit([{ path: 'src/stage-gate.js', text: rememberedVisit }])).toMatchObject({
    outcome: 'passed'
  })
  expect(await submit(guardedStore)).toMatchObject({ outcome: 'passed' })
  expect(await submit([{ path: 'src/stage-gate.js', text: neverAdvances }])).toMatchObject({
    outcome: 'failed',
    failedChecks: expect.arrayContaining(['own-run-advances-once'])
  })
})

it('reports no result, not a pass, when the tests stop early', async () => {
  const { workspaces, repositories } = await open()
  const [seed] = SEED_CASES
  if (!seed) {
    throw new Error('Expected a seed')
  }
  const result = await workspaces.withEvaluatorDirectory((directory) =>
    runHiddenTests(
      directory,
      seed.participant,
      seed.answers,
      {
        kind: 'files',
        files: [{ path: seed.answers.defects[0]?.path ?? '', text: 'process.exit(0)' }]
      },
      repositories
    )
  )
  expect(result).toMatchObject({ outcome: 'unavailable', reason: 'incomplete_report' })
})
