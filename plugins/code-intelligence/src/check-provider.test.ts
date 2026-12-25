import { expect, it } from 'vitest'
import { z } from 'zod'
import type { CheckAnswer, CheckKind } from './check-proposal/check-contract'
import { sha256 } from './content-digest'
import { BASE_COMMIT, covered } from './fixtures/compared-sources'
import { RETRIED_LAUNCH } from './fixtures/failing-flows'
import { PLUGIN_PANELS, pluginPanels } from './fixtures/golden-edits'
import { indexedWorkspace } from './fixtures/indexed-workspace'
import { observedWorkspace } from './fixtures/observed-workspace'
import { exportOf, recordedBy, recordedSpan } from './fixtures/recorded-spans'
import { noteText } from './ui/check-wording.js'

const LAUNCH = {
  start: { path: 'src/launch.ts', symbol: 'launch' },
  target: { path: 'src/worker-host.ts', symbol: 'workers.start' },
  fault: 'lost_acknowledgement'
}
const TEST_PATH = 'src/launch.test.ts'
const LAUNCH_TEST = `import { it } from 'vitest'
import { launch } from './launch'
it('launches', async () => { await launch('run-1', 'operation-1') })
`
const HEAD = 'a'.repeat(40)
const RESULT = {
  version: 1,
  checkId: 'unit',
  member: { key: 'service', host: 'local' },
  input: { kind: 'git-worktree', base: null, head: HEAD, changes: 'clean' },
  testDigest: sha256(LAUNCH_TEST),
  configDigest: 'c'.repeat(64),
  environment: 'ci',
  requirementRevision: null,
  grant: null,
  attempt: 1,
  status: 'passed',
  reason: null,
  observedAt: '2026-12-25T00:00:00.000Z',
  evidence: []
}

const answered = z.object({ ok: z.literal(true), value: z.custom<CheckAnswer>() })
type Call = ReturnType<typeof indexedWorkspace>['call']

async function suggested(call: Call, input: Record<string, unknown>): Promise<CheckAnswer> {
  return answered.parse(await call('suggest_checks', input)).value
}

const kinds = ({ proposals }: CheckAnswer) => proposals.map(({ kind }) => kind)
function checkOf({ proposals }: CheckAnswer, wanted: CheckKind) {
  const found = proposals.filter(({ kind }) => kind === wanted)
  expect(found, wanted).toHaveLength(1)
  return found[0]!
}

async function launchChecks(test: string | null = null) {
  const files = { ...RETRIED_LAUNCH, ...(test === null ? {} : { [TEST_PATH]: test }) }
  const workspace = indexedWorkspace(files)
  const index = { generationId: await workspace.refresh({ tree: 'head' }) }
  const ask = (more: Record<string, unknown> = {}) =>
    suggested(workspace.call, { index, ...LAUNCH, ...more })
  return { ...workspace, files, index, ask, answer: await ask() }
}

it('asks for one launch and for the owner before a retry when the answer to it is lost', async () => {
  const { answer, files } = await launchChecks()
  expect(answer).toMatchObject({ status: 'ok', omitted: 0, execution: 'owner_decides' })
  expect(kinds(answer)).toEqual([
    'single_launch',
    'persistent_failure',
    'later_success',
    'state_preserved'
  ])
  const check = checkOf(answer, 'single_launch')
  expect(check).toMatchObject({
    fault: { kind: 'lost_acknowledgement', path: 'src/launch.ts', symbol: 'launch' },
    initial: [
      { code: 'calls', names: ['workers.start'] },
      { code: 'condition', names: ['attempt < MAX_ATTEMPTS'] },
      { code: 'done_unanswered', names: ['workers.start'] }
    ],
    expect: [
      { code: 'one_launch', names: ['workers.start'] },
      { code: 'reconcile_first', names: ['workers.start'] },
      { code: 'same_key', label: 'operationId' }
    ],
    forbid: [
      { code: 'second_launch', names: ['workers.start'] },
      { code: 'stopped_runs', names: ['runs.commit'] }
    ],
    retry: { form: 'loop', attempts: { value: 3 }, delay: { ms: 5000 } },
    basis: 'hypothesis'
  })
  const { path, range, contentDigest } = check.fault.citation
  expect(covered(RETRIED_LAUNCH['src/launch.ts'], range)).toBe(
    'workers.start({ runId, operationId })'
  )
  expect(contentDigest).toBe(sha256(files[path as keyof typeof RETRIED_LAUNCH]))
  expect(checkOf(answer, 'persistent_failure').expect).toEqual([
    { code: 'attempts_end', value: 3, label: 'MAX_ATTEMPTS' },
    { code: 'delay_capped', value: 5000 },
    { code: 'fallback_runs', names: ['runs.markUnverifiable'] }
  ])

  const note = noteText(check, answer.coverage)
  expect(note).toContain('- Before another attempt, its owner says whether workers.start was')
  expect(note).toContain('limit MAX_ATTEMPTS = 3')
  expect(note).toContain('Nobody approved them.')
  expect(note).not.toMatch(/\{\w+\}|undefined/)
})

it('covers a catalog that keeps failing, its timers, what was allowed and its recovery', async () => {
  const files = pluginPanels('after')
  const text = 'pluginsApi.list()'
  const before = files[PLUGIN_PANELS]!.split(text)[0]!.split('\n')
  const [line, column] = [before.length, before.at(-1)!.length]
  const { call, refresh } = indexedWorkspace(files)
  const answer = await suggested(call, {
    index: { generationId: await refresh() },
    start: { path: PLUGIN_PANELS, symbol: '@call>@fetchPlugins' },
    target: { path: PLUGIN_PANELS, range: [line, column, line, column + text.length] },
    fault: 'rejection'
  })
  // The list says no, so there is no request that could have been carried out.
  expect(kinds(answer)).toEqual([
    'persistent_failure',
    'later_success',
    'timer_cleanup',
    'state_preserved'
  ])
  // This source has no limit on its attempts, and nobody may guess one.
  expect(checkOf(answer, 'persistent_failure').expect).toEqual([
    { code: 'attempts_decided' },
    { code: 'delay_capped', value: 5000 }
  ])
  expect(checkOf(answer, 'timer_cleanup')).toMatchObject({
    expect: [{ code: 'one_timer' }],
    forbid: [{ code: 'timer_left' }],
    cleanup: [{ code: 'stub_only' }, { code: 'clear_timers' }, { code: 'restore_state' }]
  })
  const kept = checkOf(answer, 'state_preserved')
  expect(kept.expect).toEqual([
    { code: 'state_kept', names: expect.arrayContaining(['set', 'pluginListFailureLogged']) },
    { code: 'consent_kept' }
  ])
  expect(kept.forbid).toEqual([{ code: 'asks_again' }])
  const recovered = checkOf(answer, 'later_success')
  expect(recovered.expect).toEqual([
    { code: 'answer_used' },
    { code: 'steps_resume', names: expect.arrayContaining(['set']) },
    { code: 'pauses_reset' }
  ])
  expect(recovered.forbid).toEqual([{ code: 'error_left' }])
})

it('gives the same check the same ID in another index and for a fault that leaves the same doubt', async () => {
  const { answer, host, refresh, ask } = await launchChecks()
  const { id } = checkOf(answer, 'single_launch')
  expect(checkOf(await ask({ fault: 'timeout' }), 'single_launch').id).toBe(id)
  const rejected = await ask({ fault: 'rejection' })
  expect(kinds(rejected)).not.toContain('single_launch')

  host.state.disk.set('src/launch.ts', `// Moved down.\n${RETRIED_LAUNCH['src/launch.ts']}`)
  const index = { generationId: await refresh({ tree: 'head' }) }
  const again = await ask({ index })
  expect(again.generation?.id).not.toBe(answer.generation?.id)
  expect(again.proposals.map((one) => one.id)).toEqual(answer.proposals.map((one) => one.id))
})

it('tells a path without a test from a test whose result is old', async () => {
  const uncovered = await launchChecks()
  expect(uncovered.answer.coverage).toMatchObject({
    state: 'uncovered',
    tests: [],
    evidence: 'none',
    next: 'write_test'
  })

  const { ask, answer } = await launchChecks(LAUNCH_TEST)
  expect(answer.coverage).toMatchObject({
    state: 'related_tests',
    tests: [{ path: TEST_PATH }],
    evidence: 'none',
    next: 'review_test'
  })
  const coverageWith = async (more: Record<string, unknown>, path = TEST_PATH) =>
    (await ask({ results: [{ test: { path }, result: { ...RESULT, ...more } }] })).coverage
  expect(await coverageWith({})).toMatchObject({
    evidence: 'applies',
    results: [{ applicability: 'applies', checkId: 'unit', link: 'declared' }],
    next: 'review_test'
  })
  expect(await coverageWith({ status: 'failed' })).toMatchObject({ evidence: 'not_passed' })
  expect(await coverageWith({ testDigest: 'd'.repeat(64) })).toMatchObject({
    evidence: 'stale',
    results: [{ applicability: 'stale', reasons: ['test_changed'] }],
    next: 'run_again'
  })
  const input = { ...RESULT.input, head: 'b'.repeat(40) }
  expect(await coverageWith({ input })).toMatchObject({
    evidence: 'stale',
    results: [{ reasons: ['input_changed'] }]
  })
  expect(await coverageWith({}, 'src/other.test.ts')).toMatchObject({
    evidence: 'none',
    results: [],
    resultsUnrelated: 1
  })
})

it('still suggests a check when no engine it knows recorded the result', async () => {
  const { ask, answer } = await launchChecks(LAUNCH_TEST)
  const result = { version: 9, engine: 'someone-elses' }
  const suggestion = await ask({ results: [{ test: { path: TEST_PATH }, result }] })
  expect(suggestion.proposals).toEqual(answer.proposals)
  expect(suggestion.coverage).toMatchObject({
    evidence: 'unknown',
    results: [{ checkId: null, applicability: 'unavailable', reasons: ['unsupported_version'] }],
    next: 'review_test'
  })
})

it('compares approved recordings by their build and names what a baseline had otherwise', async () => {
  const recorded = observedWorkspace({ files: { ...RETRIED_LAUNCH, [TEST_PATH]: LAUNCH_TEST } })
  const { approve, call, host, refresh } = recorded
  const approvalId = await approve()
  const checks = async () => {
    const index = { generationId: await refresh({ tree: 'head' }) }
    return z.custom<CheckAnswer>().parse(await call('suggest_checks', { index, ...LAUNCH }))
  }
  // It was approved, and nothing came yet.
  expect((await checks()).coverage).toMatchObject({ evidence: 'none', runs: [] })
  const text = exportOf(recordedBy([recordedSpan(1)]))
  await call('import_observations', { approvalId, export: { text } })
  expect((await checks()).coverage).toMatchObject({
    evidence: 'recorded',
    runs: [{ approvalId, build: 'same' }]
  })
  host.state.headCommit = 'b'.repeat(40)
  expect((await checks()).coverage).toMatchObject({
    evidence: 'stale',
    runs: [{ approvalId, build: 'another' }],
    next: 'run_again'
  })

  const NET = "import { send } from 'net-kit'\n"
  const now = `${NET}export async function save(user) {\n  if (!user.ready) await send(user)\n}\n`
  const then = now.replace('!user', 'user')
  const workspace = indexedWorkspace({ 'src/a.ts': now }, undefined, { base: { 'src/a.ts': then } })
  await workspace.refresh({ tree: 'base', base: BASE_COMMIT })
  const answer = await suggested(workspace.call, {
    index: { generationId: await workspace.refresh() },
    start: { path: 'src/a.ts', symbol: 'save' },
    target: { path: 'src/a.ts', range: [3, 25, 3, 35] },
    fault: 'rejection'
  })
  expect(kinds(answer)).toContain('failure_contained')
  expect(answer.changed?.changes).toMatchObject([
    { kind: 'guard_inverted', path: 'src/a.ts', symbol: 'save', citation: { path: 'src/a.ts' } }
  ])
})

it('counts the changes it leaves out, and says when more could be missing', async () => {
  const guards = (count: number, not = '') =>
    [
      "import { send } from 'net-kit'",
      'export async function save(user) {',
      ...Array.from({ length: count }, (_, at) => `  if (${not}user.ready${at}) await send(user)`),
      '}\n'
    ].join('\n')
  const changedIn = async (count: number) => {
    const now = { 'src/a.ts': guards(count) }
    const { call, refresh } = indexedWorkspace(now, undefined, {
      base: { 'src/a.ts': guards(count, '!') }
    })
    await refresh({ tree: 'base', base: BASE_COMMIT })
    const { changed } = await suggested(call, {
      index: { generationId: await refresh() },
      start: { path: 'src/a.ts', symbol: 'save' },
      target: { path: 'src/a.ts', range: [3, 25, 3, 35] },
      fault: 'rejection'
    })
    return [changed?.changes.length, changed?.omitted, changed?.partial]
  }
  expect(await changedIn(8)).toEqual([8, 0, false])
  // More than one page of a comparison holds.
  expect(await changedIn(40)).toEqual([8, 32, false])
  // More than a comparison lists.
  expect(await changedIn(70)).toEqual([8, 52, true])
})
