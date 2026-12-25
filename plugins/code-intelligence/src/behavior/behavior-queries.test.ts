import { expect, it } from 'vitest'
import {
  answered,
  BASE_COMMIT,
  cited,
  comparedCommits,
  expectCitations
} from '../fixtures/compared-sources'
import { indexedWorkspace } from '../fixtures/indexed-workspace'
import type { BehaviorResult } from './behavior-contract'

const compareFile = async (before: string, after: string, others: Record<string, string> = {}) =>
  (await comparedCommits({ 'src/a.ts': before, ...others }, { 'src/a.ts': after, ...others }))
    .result

function kinds({ changes }: BehaviorResult) {
  return changes.map(({ kind, capability }) => `${kind} ${capability.path}#${capability.symbol}`)
}

function outcomes({ changes: [first] }: BehaviorResult) {
  return first?.outcomes.map(({ change, name }) => `${change} ${name}`)
}

const NET = "import { lock, send, store } from 'net-kit'\n"

it('reports an inverted guard once, with the steps that depend on it', async () => {
  const result = await compareFile(
    `${NET}export function save(user) {
  if (user.ready) {
    send(user)
  }
}`,
    `${NET}export function save(user) {
  if (!user.ready) {
    send(user)
  }
}`
  )
  expect(kinds(result)).toEqual(['guard_inverted src/a.ts#save'])
  const [change] = result.changes
  expect(cited(change, 'before')).toEqual([
    ['condition', 'src/a.ts', 'user.ready'],
    ['step', 'src/a.ts', 'send(user)']
  ])
  expect(cited(change, 'after')).toEqual([
    ['condition', 'src/a.ts', '!user.ready'],
    ['step', 'src/a.ts', 'send(user)']
  ])
  expect(change?.before?.conditions.map(({ runsWhen }) => runsWhen)).toEqual(['holds'])
  expect(change?.after?.conditions.map(({ runsWhen }) => runsWhen)).toEqual(['fails'])
  expect(outcomes(result)).toEqual(['conditional net-kit.send'])
})

it('sees that steps after an early return depend on its condition', async () => {
  const result = await compareFile(
    `${NET}export function save(user) {
  send(user)
}`,
    `${NET}export function save(user) {
  if (user.draft) return
  send(user)
}`
  )
  expect(kinds(result)).toEqual(['guard_added src/a.ts#save'])
  expect(outcomes(result)).toEqual(['added return', 'conditional net-kit.send'])
  expect(result.changes[0]?.after?.conditions).toMatchObject([
    { runsWhen: 'fails', earlyExit: true, terms: [{ op: 'truthy', left: { label: 'user.draft' } }] }
  ])
  expect(result.changes[0]?.inferred).toMatchObject([{ claim: 'call_can_be_skipped' }])
})

it('says which calls a removed catch leaves without a handler', async () => {
  const result = await compareFile(
    `${NET}export async function save(user) {
  try {
    await send(user)
  } catch (error) {
    report(error)
  }
}
function report(error) {}`,
    `${NET}export async function save(user) {
  await send(user)
}
function report(error) {}`
  )
  expect(kinds(result)).toEqual(['catch_removed src/a.ts#save'])
  const [change] = result.changes
  expect(cited(change, 'before')).toEqual([
    ['handler', 'src/a.ts', 'catch (error) {\n    report(error)\n  }'],
    ['step', 'src/a.ts', 'send(user)']
  ])
  expect(cited(change, 'after')).toEqual([['step', 'src/a.ts', 'send(user)']])
  expect(outcomes(result)).toEqual(['removed report', 'conditional net-kit.send'])
  expect(change?.inferred).toEqual([
    {
      claim: 'later_failures_reach_callers',
      basis: 'conditional',
      assumptions: ['call_can_fail']
    }
  ])
})

it('finds a function that went to another file and compares nothing by accident', async () => {
  const save = `export function save(user) {
  if (user) {
    send(user)
  }
}`
  const { result } = await comparedCommits(
    { 'src/a.ts': `${NET}${save}\nexport const other = () => save('x')` },
    {
      'src/a.ts': "import { save } from './b'\nexport const other = () => save('x')",
      'src/b.ts': `${NET}// It lives here now.\n${save}`
    }
  )
  expect(kinds(result)).toEqual(['function_moved src/b.ts#save'])
  expect(result.changes[0]).toMatchObject({
    materiality: 'low',
    match: { basis: 'same_code' },
    before: { site: { path: 'src/a.ts', symbol: 'save' } },
    after: { site: { path: 'src/b.ts', symbol: 'save' } }
  })
})

it('ignores comments, layout and types without calling the sources equal', async () => {
  const result = await compareFile(
    'export function save(user) {\n  return user\n}',
    '// A comment.\n\nexport function save(\n  user: string // why\n) {\n  /* because */\n  return user\n}'
  )
  expect(result).toMatchObject({
    status: 'empty',
    reason: 'no_change_found',
    changes: [],
    compared: { changedFiles: 1, sameCode: 1 },
    equivalence: 'not_established'
  })
})

it('keeps both candidates when a function was split', async () => {
  const result = await compareFile(
    `${NET}export function save(user) {
  lock(user)
  send(user)
  store(user)
  store.flush()
}`,
    `${NET}export function saveRemote(user) {
  lock(user)
  send(user)
}
export function saveLocal(user) {
  store(user)
  store.flush()
}`
  )
  expect(kinds(result)).toEqual(['match_ambiguous src/a.ts#save'])
  const [change] = result.changes
  expect(change?.after).toBeNull()
  expect(change?.match).toMatchObject({
    basis: 'ambiguous',
    candidates: [
      { side: 'after', path: 'src/a.ts', symbol: 'saveRemote', range: [2, 7, 5, 1] },
      { side: 'after', path: 'src/a.ts', symbol: 'saveLocal', range: [6, 7, 9, 1] }
    ]
  })
})

it('tells a changed order from a changed wait', async () => {
  const base = `${NET}export async function save(user) {
  await lock(user)
  await send(user)
}`
  const swapped = await compareFile(
    base,
    `${NET}export async function save(user) {
  await send(user)
  await lock(user)
}`
  )
  expect(kinds(swapped)).toEqual(['order_changed src/a.ts#save'])
  expect(swapped.changes[0]).toMatchObject({
    before: { order: ['net-kit.lock', 'net-kit.send'] },
    after: { order: ['net-kit.send', 'net-kit.lock'] }
  })

  const detached = await compareFile(
    base,
    `${NET}export async function save(user) {
  void lock(user)
  await send(user)
}`
  )
  expect(kinds(detached)).toEqual(['wait_changed src/a.ts#save'])
  expect(detached.changes[0]).toMatchObject({
    before: { handling: 'awaited' },
    after: { handling: 'detached' },
    inferred: [
      {
        claim: 'later_steps_can_start_first',
        basis: 'conditional',
        assumptions: ['call_is_asynchronous']
      }
    ]
  })
  expect(cited(detached.changes[0], 'before')).toEqual([['step', 'src/a.ts', 'lock(user)']])
})

it('follows a changed constant to the loop that uses it in an unchanged file', async () => {
  const loop = `${NET}import { MAX } from './limits'
export async function save(user) {
  for (let at = 0; at < MAX; at++) {
    try {
      return await send(user)
    } catch {}
  }
}`
  const { result } = await comparedCommits(
    { 'src/a.ts': loop, 'src/limits.ts': 'export const MAX = 3' },
    { 'src/a.ts': loop, 'src/limits.ts': 'export const MAX = 10' }
  )
  expect(kinds(result)).toEqual(['retry_limit_changed src/a.ts#save'])
  expect(result.changes[0]).toMatchObject({
    before: { limit: { value: 3, label: 'MAX' } },
    after: { limit: { value: 10, label: 'MAX' } }
  })
  expect(cited(result.changes[0], 'after')).toContainEqual(['value', 'src/limits.ts', 'MAX = 10'])
})

it('reports a new condition on a step that went into a new function', async () => {
  const result = await compareFile(
    `${NET}export async function save(user) {
  await send(user)
}`,
    `${NET}export async function save(user) {
  await deliver(user)
}
async function deliver(user) {
  if (user.ready) {
    await send(user)
  }
}`
  )
  const moved = result.changes.find(({ kind }) => kind === 'step_moved')
  expect(moved).toMatchObject({
    materiality: 'medium',
    before: { site: { symbol: 'save' } },
    after: { site: { symbol: 'deliver' }, conditions: [{ runsWhen: 'holds' }] },
    outcomes: [{ change: 'conditional', name: 'net-kit.send' }]
  })
  expect(kinds(result).filter((kind) => kind.startsWith('call_'))).toEqual([])
})

it('adds an early return to the steps behind it and leaves the next one alone', async () => {
  const result = await compareFile(
    `${NET}export function save(user) {
  if (user.draft) return
  send(user)
}`,
    `${NET}export function save(user) {
  if (user.gone) return
  if (user.draft) return
  send(user)
}`
  )
  expect(kinds(result)).toEqual(['guard_added src/a.ts#save'])
  expect(outcomes(result)).toEqual([
    'added return',
    'conditional return',
    'conditional net-kit.send'
  ])
  expect(result.changes[0]?.outcomes[0]?.after?.range[0]).toBe(3)
})

it('compares a number outside functions, and calls no turned comparison a new limit', async () => {
  const script = (condition: string) =>
    `${NET}if (process.argv.length ${condition}) {\n  send(process)\n}`
  const limit = await compareFile(script('> 2'), script('> 3'))
  expect(kinds(limit)).toEqual(['limit_changed src/a.ts#null'])
  expect(limit.changes[0]).toMatchObject({
    before: { limit: { value: 2 } },
    after: { limit: { value: 3 } }
  })
  expect(cited(limit.changes[0], 'after')).toEqual([
    ['condition', 'src/a.ts', 'process.argv.length > 3'],
    ['step', 'src/a.ts', 'send(process)']
  ])
  const turned = await compareFile(script('> 2'), script('<= 3'))
  expect(kinds(turned)).toEqual(['guard_changed src/a.ts#null'])
})

it('reads the limit of a retry from a parameter without calling the retry endless', async () => {
  const poll = (tries: number) => `export function poll(attempt) {
  if (attempt >= ${tries}) return
  setTimeout(() => poll(attempt + 1), 1000)
}`
  const result = await compareFile(poll(3), poll(5))
  expect(kinds(result)).toEqual(['retry_limit_changed src/a.ts#poll'])
  expect(result.changes[0]).toMatchObject({
    before: { limit: { value: 3 }, delay: { kind: 'fixed', ms: 1000 } },
    after: { limit: { value: 5 } },
    inferred: []
  })
  expect(result.changes[0]?.unknowns).toContainEqual(
    expect.objectContaining({ side: 'after', reason: 'limit_source_unproven' })
  )
})

it('finds the limit in a member the code counts and in a predicate it calls', async () => {
  const poll = (tries: number) => `const MAX = ${tries}
const state = { tries: 0 }
const again = () => state.tries < MAX
export function poll() {
  if (!again()) return
  state.tries += 1
  setTimeout(poll, 1000)
}`
  const result = await compareFile(poll(3), poll(5))
  const change = result.changes.find(({ kind }) => kind === 'retry_limit_changed')
  expect(change).toMatchObject({
    before: { limit: { value: 3, label: 'MAX' } },
    after: { limit: { value: 5, label: 'MAX' } },
    inferred: []
  })
  expect(change?.unknowns.map(({ reason }) => reason)).not.toContain('limit_source_unproven')
})

const watcher = (tries: number, retry: string, others = '') => ({
  'src/lock.ts': 'export async function withLock(work) { await work() }',
  'src/a.ts': `import { api, queue } from 'remote'
import { withLock } from './lock'
export class Watcher {
  tries = 0
  async poll() {
    try { await api.read() } catch {
      if (this.tries >= ${tries}) return
      this.tries += 1
      setTimeout(() => ${retry}, 1000)
    }
  }
}
${others}`
})

it('follows a retry through a function that is handed over, as a trace does', async () => {
  const retry = 'withLock(() => this.poll())'
  const { workspace, ids, result } = await comparedCommits(watcher(3, retry), watcher(5, retry))
  expect(kinds(result)).toEqual(['retry_limit_changed src/a.ts#Watcher.poll'])
  expect(result).toMatchObject({
    status: 'ok',
    changes: [
      {
        before: { limit: { value: 3 } },
        after: { limit: { value: 5 }, delay: { kind: 'fixed', ms: 1000 } },
        unknowns: []
      }
    ]
  })
  const start = { path: 'src/a.ts', symbol: 'Watcher.poll' }
  const index = { generationId: ids.after }
  expect(await workspace.call('trace_flow', { index, start })).toMatchObject({
    value: {
      steps: expect.arrayContaining([
        expect.objectContaining({ stop: 'cycle', to: expect.objectContaining(start) })
      ])
    }
  })
})

it('says when nobody knows whether the function on the way back runs', async () => {
  const retry = 'queue.lanes[0].add(() => this.poll())'
  const { result } = await comparedCommits(watcher(3, retry), watcher(5, retry))
  expect(kinds(result)).toEqual(['retry_limit_changed src/a.ts#Watcher.poll'])
  expect(result.changes[0]?.unknowns).toMatchObject([
    { side: 'before', reason: 'callback_may_not_run', path: 'src/a.ts' },
    { side: 'after', reason: 'callback_may_not_run', path: 'src/a.ts' }
  ])
})

it('finds a timer that makes the object again whose constructor set it', async () => {
  const session = (tries: number) => `${NET}export class Session {
  constructor(attempt) {
    if (attempt >= ${tries}) return
    setTimeout(() => new Session(attempt + 1), 1000)
  }
}`
  const result = await compareFile(session(3), session(5))
  expect(kinds(result)).toEqual(['retry_limit_changed src/a.ts#Session.constructor'])
})

it.each([
  [
    'depth',
    'step0(this)',
    Array.from({ length: 9 }, (_, at) => `function step${at}(own) { step${at + 1}(own) }`),
    'function step9(own) { own.poll() }'
  ],
  [
    'nodes',
    'fan()',
    Array.from({ length: 90 }, (_, at) => `function leaf${at}() {}`),
    `function fan() { ${Array.from({ length: 90 }, (_, at) => `leaf${at}()`).join('; ')} }`
  ]
])('names the limit on %s that ends the search for a retry', async (limit, retry, many, last) => {
  const others = [...many, last].join('\n')
  const { result } = await comparedCommits(watcher(3, retry, others), watcher(5, retry, others))
  expect(kinds(result)).toEqual(['limit_changed src/a.ts#Watcher.poll'])
  expect(result).toMatchObject({ status: 'partial', limits: [limit] })
})

it('reports a statement on local values that moves to another branch beside other edits', async () => {
  const result = await compareFile(
    `${NET}export function save(user) {
  let total = 0
  if (user.ready) {
    send(user)
  }
  total = 1
  return total
}`,
    `${NET}export function save(user) {
  let total = 0
  if (user.ready) {
    send(user)
    total = 1
  }
  lock(user)
  return total
}`
  )
  expect(kinds(result)).toEqual(['call_added src/a.ts#save', 'code_changed src/a.ts#save'])
  for (const side of ['before', 'after'] as const) {
    expect(cited(result.changes[1], side)).toEqual([['step', 'src/a.ts', 'total = 1']])
  }
})

it('reports an edited class field beside an edited method', async () => {
  const store = (wide: string, call: string) => `${NET}export class Store {
  wide = ${wide}
  save(user) {
    ${call}(user)
  }
}`
  const result = await compareFile(store('size * 2', 'lock'), store('size * 3', 'send'))
  expect(kinds(result)).toContain('code_changed src/a.ts#Store')
  const field = result.changes.find(({ kind }) => kind === 'code_changed')
  expect(cited(field, 'after')).toEqual([['step', 'src/a.ts', 'wide = size * 3']])
})

it('never lets an edit it cannot explain go by in silence', async () => {
  const result = await compareFile(
    'export function size(x) {\n  const wide = x.a * 2\n  return wide\n}',
    'export function size(x) {\n  const wide = x.a * 3\n  return wide\n}'
  )
  expect(kinds(result)).toEqual(['code_changed src/a.ts#size'])
  expect(cited(result.changes[0], 'after')).toEqual([['step', 'src/a.ts', 'const wide = x.a * 3']])
  expect(result.changes[0]?.unknowns).toContainEqual(
    expect.objectContaining({ side: 'after', reason: 'unmodeled_code' })
  )
})

it('says so when it cannot see who answers a call or whether a callback runs', async () => {
  const result = await compareFile(
    'export function start(bus) {\n  return bus\n}',
    'export function start(bus) {\n  bus.later(() => 1)\n  return bus\n}'
  )
  const added = result.changes.find(({ kind }) => kind === 'call_added')
  expect(added?.unknowns.map(({ reason }) => reason)).toEqual(
    expect.arrayContaining(['dynamic_call', 'callback_may_not_run', 'callers_not_found'])
  )
})

it('lists tests as related code and never as results', async () => {
  const test = `import { it } from 'vitest'
import { save } from './a'
it('saves', () => { save({ ready: true }) })`
  const result = await compareFile(
    `${NET}export function save(user) { if (user.ready) { send(user) } }`,
    `${NET}export function save(user) { if (!user.ready) { send(user) } }`,
    { 'src/a.test.ts': test }
  )
  expect(result.changes[0]?.tests).toMatchObject([{ path: 'src/a.test.ts' }])
  expect(result.checkOutcomes).toBe('unavailable')
})

const BEFORE = {
  'src/a.ts': `${NET}export function save(user) {\n  if (user.ready) {\n    send(user)\n  }\n}`,
  'src/b.ts': `${NET}export function drop(user) {\n  lock(user)\n}`
}
const AFTER = {
  'src/a.ts': `${NET}export function save(user) {\n  if (!user.ready) {\n    send(user)\n  }\n}`
}

/** A folder has no commits, so its baseline is an index of the earlier texts as buffers. */
async function comparedFolder(omitted: string[]) {
  const workspace = indexedWorkspace({ ...BEFORE, ...AFTER }, undefined, { kind: 'folder' })
  const { host, refresh, call } = workspace
  const before = await refresh({
    overlays: [{ relativePath: 'src/a.ts', version: 'turn-1', content: BEFORE['src/a.ts'] }]
  })
  omitted.forEach((path) => host.state.omitted.add(path))
  const after = await refresh()
  const compare = async (input: Record<string, unknown> = {}) => {
    const answer = await call('compare_behavior', {
      before: { generationId: before },
      after: { generationId: after },
      ...input
    })
    return answered.parse(answer).value
  }
  return { compare }
}

it('compares two manifests of a folder without taking a missing file for a removed one', async () => {
  const { compare } = await comparedFolder(['src/b.ts'])
  const result = await compare()
  expect(kinds(result)).toEqual(['guard_inverted src/a.ts#save'])
  expect(result.status).toBe('partial')
  expect(result.before?.source).toMatchObject({ kind: 'folder', headCommit: null })
  expect(result.gaps).toEqual([
    { side: 'after', reason: 'index_incomplete', count: 1, detail: 'unreadable: 1' },
    { side: 'after', reason: 'file_not_captured', path: 'src/b.ts' }
  ])
  // The buffer that held the baseline is gone. What the folder holds now is not a stand-in for it.
  const quoted = await compare({ quotes: true })
  expect(quoted.gaps).toContainEqual({
    side: 'before',
    reason: 'source_unavailable',
    path: 'src/a.ts',
    detail: 'source_changed'
  })
  expect(quoted.changes[0]?.before?.citations.every(({ quote }) => quote === undefined)).toBe(true)
  expect(cited(quoted.changes[0], 'after')).toContainEqual(['condition', 'src/a.ts', '!user.ready'])
})

it('refuses a baseline it has no index of instead of taking another one', async () => {
  const workspace = indexedWorkspace(AFTER, undefined, { base: BEFORE })
  const { host, call, refresh } = workspace
  const after = { generationId: await refresh() }
  const { workspaceId } = host
  host.state.base = null
  expect(
    await call('refresh_index', {
      operationId: 'operation-base',
      workspaceId,
      tree: 'base',
      base: BASE_COMMIT
    })
  ).toMatchObject({ value: { status: 'unavailable', reason: 'base_unavailable' } })
  for (const [before, reason] of [
    [{ workspaceId, tree: 'base', base: BASE_COMMIT }, 'not_indexed'],
    [{ generationId: 'f'.repeat(32) }, 'generation_unavailable']
  ]) {
    const answer = await call('compare_behavior', { before, after })
    expect(answer).toMatchObject({
      ok: true,
      value: {
        status: 'unavailable',
        reason: 'baseline_unavailable',
        before: null,
        after: { id: after.generationId },
        changes: [],
        gaps: [{ side: 'before', reason }]
      }
    })
  }
})

it('refuses to compare a folder of a workspace with all of it', async () => {
  const { ids, compare, workspace } = await comparedCommits(BEFORE, AFTER)
  const part = await workspace.refresh({ within: 'src' })
  expect(part).not.toBe(ids.after)
  expect(await compare({ after: { generationId: part } })).toMatchObject({
    status: 'unavailable',
    reason: 'scope_differs',
    changes: []
  })
})

it('limits the answer to the files the caller names, and names no file it cannot know', async () => {
  const { compare } = await comparedCommits(BEFORE, AFTER)
  const own = await compare({ paths: ['src/b.ts'] })
  expect(kinds(own)).toEqual(['function_removed src/b.ts#drop'])
  const other = await compare({ paths: ['src/unknown.ts'] })
  expect(other).toMatchObject({
    status: 'partial',
    changes: [],
    gaps: [{ reason: 'file_not_captured', path: 'src/unknown.ts' }]
  })
})

it('keeps a change when only a function it may have become is in the named file', async () => {
  const { compare } = await comparedCommits(
    {
      'src/a.ts': `${NET}export function save(user) {
  lock(user)
  send(user)
  store(user)
  store.flush()
}`,
      'src/b.ts': 'export {}\n'
    },
    {
      'src/a.ts': 'export {}\n',
      'src/b.ts': `${NET}export function saveRemote(user) {
  lock(user)
  send(user)
}
export function saveLocal(user) {
  store(user)
  store.flush()
}`
    }
  )
  expect(kinds(await compare({ paths: ['src/b.ts'] }))).toEqual(['match_ambiguous src/a.ts#save'])
})

it('pages through changes and counts the ones it leaves out', async () => {
  const text = (call: string) =>
    `${NET}${Array.from({ length: 60 }, (_, at) => `export function step${at}(user) {\n  ${call}(user)\n}`).join('\n')}`
  const before = { 'src/a.ts': text('lock') }
  const after = { 'src/a.ts': text('send') }
  const { compare } = await comparedCommits(before, after)
  const seen: string[] = []
  let cursor: string | null = null
  let pages = 0
  let total = 0
  do {
    const page: BehaviorResult = await compare({ changes: 200, ...(cursor ? { cursor } : {}) })
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(64 * 1024)
    expectCitations({ before, after }, page.changes)
    seen.push(...page.changes.map(({ id }) => id))
    total = page.total
    cursor = page.cursor
    pages += 1
  } while (cursor !== null)
  expect(pages).toBeGreaterThan(1)
  expect(new Set(seen).size).toBe(total)

  const few = await compare({ changes: 5 })
  expect(few).toMatchObject({ status: 'partial', total: 5, limits: ['changes'] })
  expect(few.omitted.high).toBe(total - 5)
  const foreign = await compare({ changes: 6, cursor: `${'a'.repeat(32)}.${'b'.repeat(32)}` })
  expect(foreign).toMatchObject({ status: 'stale', reason: 'cursor_of_another_question' })
})

it('says which file differs when it cannot say where', async () => {
  const result = await compareFile(
    'export function one() {}\nexport function two() {}',
    'export function two() {}\nexport function one() {}'
  )
  expect(result).toMatchObject({
    status: 'partial',
    changes: [],
    gaps: [{ reason: 'change_not_located', path: 'src/a.ts' }]
  })
})
