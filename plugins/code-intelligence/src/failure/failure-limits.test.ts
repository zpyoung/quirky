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
  await pause()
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
  // The loop around `round` repeats what `round` did before the failure.
  const [round] = result.frames
  expect(
    result.steps.find(({ frame, name }) => frame === round?.id && name === 'remote.api.pause')
  ).toMatchObject({
    notes: ['effect_before_failure', 'repeated', 'no_idempotency_evidence']
  })

  expect(await ask()).toEqual(result)
  // An index with another file gives other IDs, and the same verdict on each step.
  const verdicts = ({ steps }: typeof result) => steps.map(({ category, name }) => [category, name])
  const { result: rebuilt } = await analyzedFailure({ ...source, 'src/more.ts': '' }, QUESTION)
  expect(verdicts(rebuilt)).toEqual(verdicts(result))
})

it.each([
  [
    'a handler gets back through another function',
    `export async function run(attempt = 0) {
  try { await work() } catch { await again(attempt + 1) }
}
async function again(attempt: number) {
  if (attempt > 2) return
  await pause()
  await run(attempt)
}`,
    {
      form: 'recursion',
      repeats: 'again',
      attempts: { state: 'capped', value: 2 },
      delay: { state: 'computed' }
    },
    ['duplicate_dispatch']
  ],
  [
    'a caller asks again because the fallback gave nothing',
    `export async function run() {
  while (true) { if (await attempt()) return }
}
async function attempt() {
  const made = await work().catch(() => null)
  return made
}`,
    { form: 'loop', repeats: 'attempt', attempts: { state: 'no_cap_found' } },
    ['duplicate_dispatch', 'no_retry_cap_found']
  ],
  [
    'a label names the loop around the handler',
    `export async function run() {
  each: for (let at = 0; at < 3; at += 1) {
    try { await work(); return } catch { continue each }
  }
}`,
    { form: 'loop', repeats: 'work', attempts: { state: 'capped', value: 3 } },
    ['duplicate_dispatch']
  ],
  [
    'a timer hands the function to another one',
    `export async function run(attempt = 0) {
  try { await work() } catch {
    if (attempt > 2) return
    setTimeout(() => locked(() => run(attempt + 1)), 1000)
  }
}
async function locked(job: () => Promise<void>) { await job() }`,
    {
      form: 'timer',
      repeats: 'run',
      attempts: { state: 'capped', value: 2 },
      delay: { state: 'fixed', ms: 1000 }
    },
    ['duplicate_dispatch']
  ],
  [
    'a handler hands the function to another one',
    `export async function run(attempt = 0) {
  try { await work() } catch { if (attempt < 3) await locked(() => run(attempt + 1)) }
}
async function locked(job: () => Promise<void>) { await job() }`,
    { form: 'recursion', repeats: 'locked', attempts: { state: 'capped', value: 3 } },
    ['duplicate_dispatch']
  ],
  [
    'a handler starts the function for each item',
    `export async function run(ids: string[]) {
  try { await work() } catch { ids.forEach((id) => run([id])) }
}`,
    { form: 'recursion', repeats: 'ids.forEach', attempts: { state: 'no_cap_found' } },
    ['duplicate_dispatch', 'no_retry_cap_found']
  ]
])('finds a retry when %s', async (_name, run, retry, risks) => {
  const { result } = await analyzedFailure(files(run), QUESTION)
  expect(result.retries).toMatchObject([retry])
  expect(result.risks.map(({ kind }) => kind)).toEqual(risks)
})

it('counts a function that calls itself as one retry', async () => {
  const run = "export async function run() { try { await fetch('a') } catch { await run() } }"
  const at = run.indexOf('fetch')
  const { result } = await analyzedFailure(
    { 'src/run.ts': run },
    { ...QUESTION, target: { path: 'src/run.ts', range: [1, at, 1, at + "fetch('a')".length] } }
  )
  expect(result.retries).toMatchObject([
    { form: 'recursion', repeats: 'run', attempts: { state: 'no_cap_found' } }
  ])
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

it('says when the search for a retry was cut short', async () => {
  const chain = Array.from({ length: 9 }, (_, at) => `function step${at}() { step${at + 1}() }`)
  const { ask } = await analyzedFailure(
    files(`export async function run() {
  try { await work() } catch { setTimeout(() => step0(), 1000) }
}
${chain.join('\n')}
function step9() { void run() }`),
    QUESTION
  )
  expect(await ask({ depth: 12 })).toMatchObject({
    status: 'partial',
    retries: [],
    limits: ['depth'],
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
