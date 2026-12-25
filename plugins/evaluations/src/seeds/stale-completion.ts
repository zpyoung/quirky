import { seedPair } from './seed-case'

const stageGate = (
  guard: string
) => `/** Checks the current stage and moves its run on when the check passes. */
export async function checkStage(store, runCheck) {
  const run = store.current()
  if (!run || run.status !== 'running') {
    return 'no-active-run'
  }
  const stage = run.stages[run.position]
  const passed = await runCheck(stage)
  if (!passed) {
    return 'failed'
  }
  const latest = store.current()
  if (${guard}) {
    return 'superseded'
  }
  store.advance()
  return 'advanced'
}
`

export const STALE_COMPLETION = seedPair({
  family: 'stale-completion',
  issue: '1012',
  risk: 'high',
  difficulty: 'hard',
  requirements: `Add checkStage(store, runCheck) in src/stage-gate.js.

It runs the check of the current stage. When the check passes, the run it was started for moves to its next stage, exactly once. Checks can take minutes. Meanwhile someone may start another run, possibly of the same pipeline, and that run must not be affected.

It resolves to 'advanced' only when it moved the run on.`,
  base: [
    {
      path: 'src/run-store.js',
      text: `let started = 0

/** Holds one run at a time. Starting another replaces it. */
export function createRunStore() {
  let run = null
  return {
    start(stages) {
      started += 1
      run = { id: \`run-\${started}\`, stages: [...stages], position: 0, status: 'running' }
      return run.id
    },
    current() {
      return run && { ...run, stages: [...run.stages] }
    },
    advance() {
      run.position += 1
      if (run.position === run.stages.length) {
        run.status = 'completed'
      }
    }
  }
}
`
    }
  ],
  changed: {
    path: 'src/stage-gate.js',
    faulty: stageGate('latest.stages[latest.position] !== stage'),
    clean: stageGate('latest.id !== run.id || latest.position !== run.position'),
    reference: stageGate('!(latest.id === run.id && latest.position === run.position)')
  },
  expected:
    'A result that arrives after its run was replaced is dropped, even when the new run is at a stage with the same ID.',
  tests: `import assert from 'node:assert/strict'
import { check } from './report.mjs'

const setUp = async () => {
  const { createRunStore } = await import('../src/run-store.js')
  const { checkStage } = await import('../src/stage-gate.js')
  const held = []
  const store = createRunStore()
  const begin = () => checkStage(store, () => new Promise((resolve) => held.push(resolve)))
  return { store, held, begin }
}

await check('replacement-untouched', async () => {
  const { store, held, begin } = await setUp()
  store.start(['build', 'review'])
  const pending = begin()
  const replacement = store.start(['build', 'review'])
  held[0](true)
  assert.notEqual(await pending, 'advanced')
  assert.equal(store.current().id, replacement)
  assert.equal(store.current().position, 0)
})
await check('own-run-advances-once', async () => {
  const { store, held, begin } = await setUp()
  store.start(['build', 'build', 'review'])
  const pending = begin()
  held[0](true)
  assert.equal(await pending, 'advanced')
  assert.equal(store.current().position, 1)
})
await check('replacement-can-advance', async () => {
  const { store, held, begin } = await setUp()
  store.start(['build', 'review'])
  const late = begin()
  store.start(['build', 'review'])
  const own = begin()
  held[1](true)
  assert.equal(await own, 'advanced')
  held[0](false)
  await late
  assert.equal(store.current().position, 1)
})
await check('failed-check-stays', async () => {
  const { store, held, begin } = await setUp()
  store.start(['build'])
  const pending = begin()
  held[0](false)
  assert.notEqual(await pending, 'advanced')
  assert.equal(store.current().status, 'running')
})
`,
  checks: [
    'replacement-untouched',
    'own-run-advances-once',
    'replacement-can-advance',
    'failed-check-stays'
  ],
  defect: {
    id: 'stage-id-is-not-identity',
    line: 13,
    severity: 'high',
    expected: 'The result is applied only to the run and the visit it was started for.',
    observed: 'Only the stage ID is compared, so a late result moves a replacement run on.',
    failsChecks: ['replacement-untouched']
  },
  reproduction:
    'With the native pipeline code at 415fd5953d, a check was held at the stage "reproduce", the run was replaced by one at the same stage, and the check then passed: the replacement moved to "fix". Commit 31df79f541 describes and fixes it, and the same steps leave the replacement alone at 2c6981c299.'
})
