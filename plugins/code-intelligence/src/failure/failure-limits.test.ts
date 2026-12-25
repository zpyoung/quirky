import { expect, it } from 'vitest'
import { analyzedFailure } from '../fixtures/analyzed-failure'

const files = (run: string) => ({
  'src/steps.ts': `import { api } from 'remote'
export async function work() { await api.work() }
export async function pause() { await api.pause() }
`,
  'src/run.ts': `import { pause, work } from './steps'\n${run}\n`
})
const QUESTION = {
  start: { path: 'src/run.ts', symbol: 'run' },
  target: { path: 'src/steps.ts', symbol: 'work' },
  fault: 'lost_acknowledgement'
}

it('ends on a cycle and on repeats without a cap, and says that none was found', async () => {
  const source = files(`export async function run() {
  while (true) {
    try {
      await round()
      return
    } catch {
      await pause()
    }
  }
}
async function round() {
  await work()
  await run()
}`)
  const { result, ask } = await analyzedFailure(source, QUESTION)
  expect(result.status).toBe('ok')
  expect(result.retries).toMatchObject([
    {
      form: 'loop',
      repeats: 'round',
      attempts: { state: 'no_cap_found' },
      delay: { state: 'computed' }
    }
  ])
  expect(result.risks.map(({ kind, evidence }) => [kind, evidence])).toEqual([
    ['duplicate_dispatch', 'none_found'],
    ['no_retry_cap_found', undefined]
  ])

  expect(await ask()).toEqual(result)
  // An index with another file gives other IDs, and the same verdict on each step.
  const verdicts = ({ steps }: typeof result) => steps.map(({ category, name }) => [category, name])
  const { result: rebuilt } = await analyzedFailure({ ...source, 'src/more.ts': '' }, QUESTION)
  expect(verdicts(rebuilt)).toEqual(verdicts(result))
})

it('reports a rejection that nothing handles', async () => {
  const { result } = await analyzedFailure(
    files(`export function run() {
  setTimeout(async () => { await work() }, 1000)
  void work()
}`),
    QUESTION
  )
  expect(
    result.risks.map(({ kind, frame }) => [
      kind,
      result.frames.find(({ id }) => id === frame)?.call.name
    ])
  ).toEqual([
    ['missing_handler', 'work'],
    ['missing_handler', 'setTimeout']
  ])
})

it('says what a search that was cut short leaves open', async () => {
  const chain = files(`export async function run() { await first() }
async function first() { await second() }
async function second() { await work() }`)
  const { ask, result } = await analyzedFailure(chain, QUESTION)
  expect(result.frames.map(({ function: { symbol } }) => symbol)).toEqual([
    'second',
    'first',
    'run'
  ])
  expect(await ask({ depth: 1 })).toMatchObject({
    status: 'partial',
    reason: 'target_not_reached',
    limits: ['depth'],
    unknowns: [{ reason: 'search_truncated' }],
    omitted: { unvisited: 1 }
  })

  let ticks = 0
  const late = await analyzedFailure(chain, QUESTION, { now: () => (ticks += 1), elapsedMs: 5 })
  expect(late.result).toMatchObject({
    status: 'partial',
    reason: 'limit_reached',
    flows: [],
    limits: ['time'],
    unknowns: [{ reason: 'search_truncated' }]
  })
})

it('pages a long answer without losing a step or changing its verdict', async () => {
  const many = files(
    `export async function run(x: number) {
  await work()
${Array.from({ length: 120 }, (_, at) => `  if (x > ${at}) { await pause() }`).join('\n')}
}`
  )
  const { ask, result } = await analyzedFailure(many, { ...QUESTION, steps: 200 })
  expect(result).toMatchObject({ limits: ['nodes'], total: 200, omitted: { steps: 41 } })
  const seen = [...result.steps]
  for (let { cursor } = result; cursor;) {
    const page = await ask({ cursor })
    expect(page).toMatchObject({ total: 200, summary: result.summary, frames: result.frames })
    seen.push(...page.steps)
    cursor = page.cursor
  }
  expect(new Set(seen.map(({ id }) => id)).size).toBe(200)
  expect(await ask({ cursor: result.cursor, fault: 'timeout' })).toMatchObject({
    status: 'stale',
    reason: 'cursor_of_another_question'
  })
})

it('refuses a step it can no longer place', async () => {
  const { ask, result } = await analyzedFailure(
    files('export async function run() { await work() }'),
    QUESTION
  )
  const { path, range, contentDigest } = result.flows[0]!.failed.citation
  expect(await ask({ target: { path, range, contentDigest } })).toMatchObject({
    status: 'ok',
    flows: [{ failed: { name: 'work' } }]
  })
  expect(await ask({ target: { path, range, contentDigest: 'older' } })).toMatchObject({
    status: 'stale',
    reason: 'target_changed',
    flows: []
  })
  expect(await ask({ target: { path, symbol: 'gone' } })).toMatchObject({
    status: 'empty',
    reason: 'target_not_found'
  })
  expect(await ask({ target: { path: 'src/steps.ts', symbol: 'pause' } })).toMatchObject({
    status: 'empty',
    reason: 'target_not_reached'
  })
})
