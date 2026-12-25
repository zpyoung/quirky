import { expect, it } from 'vitest'
import { z } from 'zod'
import { sha256 } from '../content-digest'
import { LOOP_STEPS } from '../fixtures/interrupted-loop'
import { LOOP_START, LOOP_WORKSPACE } from '../fixtures/interrupted-loop-workspace'
import { matchedWorkspace, orderRows } from '../fixtures/matched-run'
import { exportOf, recordedBy, recordedSpan, spanId, TRACE_ID } from '../fixtures/recorded-spans'
import { MERGE_BASE } from '../fixtures/source-host'
import { providePinnedIndex } from '../pinned-index-provider'

const SEND = { 'quirky.step.id': 'loop.send-prompt', 'quirky.operation.id': 'loop-1:1' }
const endingAt = (milliseconds: number) => ({ endTimeUnixNano: `${milliseconds}000000` })
const linkTo = (number: number) => ({ links: [{ traceId: TRACE_ID, spanId: spanId(number) }] })
const readyIndex = z.object({ generationId: z.string() })
const refusedBuild = z.object({
  generation: z.object({ source: z.object({ manifestDigest: z.string() }) })
})

it('claims no order from the ends of siblings, and counts a repeated delivery once', async () => {
  const { call, imported, match, recorded } = await matchedWorkspace()
  // The second sibling ends long before the first.
  const siblings = [
    recordedSpan(1, {}, endingAt(100)),
    recordedSpan(2, SEND, { ...endingAt(90), parentSpanId: spanId(1) }),
    recordedSpan(3, SEND, { ...endingAt(20), parentSpanId: spanId(1) })
  ]
  const approvalId = await imported(recorded(siblings))
  const answer = await match(approvalId)
  expect(orderRows(answer)).toEqual([
    [1, []],
    [2, [[1, 'sequence']]],
    [
      3,
      [
        [2, 'sequence'],
        [1, 'parent']
      ]
    ]
  ])
  expect(answer).toMatchObject({
    attempts: [{ relation: 'sequence', spans: [{ repeats: [] }, { repeats: [] }] }]
  })

  const repeated = { approvalId, export: { text: recorded(siblings.toReversed()) } }
  expect(await call('import_observations', repeated)).toMatchObject({
    receipt: { accepted: 0, duplicate: 3 }
  })
  const { steps, spans, attempts, coverage } = await match(approvalId)
  expect({ steps, spans, attempts, coverage }).toEqual({
    steps: answer.steps,
    spans: answer.spans,
    attempts: answer.attempts,
    coverage: answer.coverage
  })
})

it('leaves siblings that nobody counted unordered', async () => {
  const { imported, match, recorded } = await matchedWorkspace()
  const uncounted = { ...SEND, 'quirky.sequence': undefined }
  const approvalId = await imported(
    recorded([
      recordedSpan(1, { 'quirky.sequence': undefined }),
      recordedSpan(2, uncounted, { ...endingAt(90), parentSpanId: spanId(1) }),
      recordedSpan(3, uncounted, { ...endingAt(20), parentSpanId: spanId(1) })
    ])
  )
  const answer = await match(approvalId)
  const parent = answer.spans.find((span) => span.parent === null)
  expect(parent?.startedAfter).toEqual([])
  for (const { startedAfter } of answer.spans.filter((span) => span !== parent)) {
    expect(startedAfter).toEqual([{ span: parent?.id, basis: 'parent' }])
  }
  expect(answer).toMatchObject({ attempts: [{ relation: 'unordered' }] })
})

it('drops order claims that contradict each other', async () => {
  const { imported, match, recorded } = await matchedWorkspace()
  const approvalId = await imported(
    recorded([
      // Says that it follows a span its own program started later.
      recordedSpan(1, SEND, linkTo(2)),
      recordedSpan(2, SEND),
      recordedSpan(3, { ...SEND, 'quirky.sequence': 7 }),
      recordedSpan(4, { ...SEND, 'quirky.sequence': 7 })
    ])
  )
  const answer = await match(approvalId)
  expect(answer.spans.every(({ gaps }) => gaps.includes('repeated_sequence'))).toBe(true)
  // Nothing is left to order them by but the link, which a repeated number doesn't contradict.
  expect(answer.spans.flatMap(({ startedAfter }) => startedAfter)).toMatchObject([
    { basis: 'link' }
  ])

  const other = await matchedWorkspace()
  const contradicting = await other.imported(
    other.recorded([recordedSpan(1, SEND, linkTo(2)), recordedSpan(2, SEND)])
  )
  const conflicting = await other.match(contradicting)
  expect(orderRows(conflicting)).toEqual([
    [1, []],
    [2, [[1, 'sequence']]]
  ])
  expect(conflicting.spans.every(({ gaps }) => gaps.includes('conflicting_order'))).toBe(true)
  expect(conflicting).toMatchObject({
    attempts: [{ relation: 'sequence', spans: [{ repeats: [] }, { repeats: [] }] }]
  })
})

it('calls nothing observed when the program was not instrumented', async () => {
  const { imported, match, recorded } = await matchedWorkspace()
  const approvalId = await imported(
    recorded([recordedSpan(1, {}, { status: undefined })], { 'quirky.steps.digest': undefined })
  )
  const answer = await match(approvalId, { files: [] })
  expect(new Set(answer.steps.map(({ observation }) => observation.reason))).toEqual(
    new Set(['instrumentation_unknown'])
  )
  expect(answer).toMatchObject({
    status: 'partial',
    spans: [{ outcome: 'unknown', match: { status: 'unmatched', reason: 'no_source_evidence' } }],
    coverage: {
      steps: { observed: 0, instrumented: { unknown: 'no_step_manifest' } },
      spans: { held: 1, expected: { unknown: 'not_declared' } }
    }
  })
})

it('knows what was instrumented only when every program of the run said so', async () => {
  const { call, imported, match } = await matchedWorkspace()
  const steps = { 'quirky.steps.digest': sha256(LOOP_STEPS) }
  const program = (name: string, span: unknown, attributes: Record<string, unknown> = {}) =>
    recordedBy([span], {
      'service.instance.id': name,
      'quirky.coverage.expected': 1,
      ...attributes
    })
  // It records no step, and still says that it could have.
  const declaring = program('one', recordedSpan(1), steps)
  const approvalId = await imported(exportOf(declaring))
  const answer = await match(approvalId)
  expect(answer).toMatchObject({
    status: 'ok',
    files: [{ use: 'step_manifest' }],
    coverage: { steps: { unknown: 7, instrumented: 2 } }
  })

  const otherTrace = { traceId: 'c'.repeat(32) }
  const silent = program('two', recordedSpan(1, {}, otherTrace))
  await call('import_observations', { approvalId, export: { text: exportOf(silent) } })
  // Also when only the spans of the program that did say so are asked for.
  for (const input of [{}, { trace: answer.spans[0]?.trace }]) {
    const mixed = await match(approvalId, input)
    expect(mixed).toMatchObject({
      status: 'partial',
      coverage: { steps: { instrumented: { unknown: 'no_step_manifest' } } }
    })
    expect(mixed.steps.map(({ observation }) => observation.reason)).not.toContain(
      'not_instrumented'
    )
  }
})

/** The index of a tree the host pinned, with the files the run was recorded from. */
async function pinnedIndex({
  directory,
  host,
  open
}: Awaited<ReturnType<typeof matchedWorkspace>>): Promise<{ generationId: string }> {
  const pin = 'd'.repeat(64)
  host.state.pins.set(pin, new Map(Object.entries(LOOP_WORKSPACE)))
  const request = { operationId: 'pinned-loop', workspaceId: host.workspaceId, pin }
  return readyIndex.parse(
    await providePinnedIndex(host.context(directory, 'desktop'), request, open)
  )
}

it('binds a run to the build it recorded and to no other', async () => {
  const workspace = await matchedWorkspace()
  const { ask, binding, host, imported, index, recorded, refresh } = workspace
  const approvalId = await imported(recorded([recordedSpan(1, SEND)]))
  expect(await ask(approvalId)).toMatchObject({ workspace: 'not_checked' })
  expect(await ask(approvalId, { requireCurrent: true })).toMatchObject({ workspace: 'current' })

  const refused = async (input: Record<string, unknown>, status: string, reason: string) => {
    const answer = await ask(approvalId, input)
    expect(answer).toMatchObject({ status, reason })
    expect(answer).not.toHaveProperty('spans')
    expect(answer).not.toHaveProperty('steps')
  }
  // The files are the same, but edits that nobody committed can't be ruled out later.
  await refused({ index: { generationId: await refresh() } }, 'stale', 'build_not_proven')
  await refused({ index: await pinnedIndex(workspace) }, 'stale', 'build_not_proven')

  host.state.headCommit = 'b'.repeat(40)
  await refused({ requireCurrent: true }, 'stale', 'workspace_changed')
  const next = { generationId: await refresh({ tree: 'head' }) }
  await refused({ index: next }, 'stale', 'build_mismatch')
  await refused({ index }, 'unavailable', 'generation_unavailable')

  // The index holds the files of the merge base, whichever commit it was asked for by.
  const asked = 'a'.repeat(40)
  const base = { generationId: await refresh({ tree: 'base', base: asked }) }
  await refused({ index: base }, 'stale', 'build_mismatch')
  const merged = await imported(
    recorded([recordedSpan(1, SEND)], { 'quirky.build.digest': MERGE_BASE }),
    { binding: { ...binding, build: { kind: 'commit', digest: MERGE_BASE } } }
  )
  expect(await ask(merged, { index: base, requireCurrent: true })).toMatchObject({
    generation: { source: { tree: 'base', baseCommit: MERGE_BASE } },
    workspace: 'base_commit'
  })
})

it('binds a folder by its manifest', async () => {
  const workspace = await matchedWorkspace({ kind: 'folder' })
  const { ask, binding, host, imported, recorded, refresh } = workspace
  const spans = [recordedSpan(1, SEND)]
  const wrong = await imported(recorded(spans, { 'quirky.build.digest': 'f'.repeat(64) }))
  const refused = await ask(wrong)
  expect(refused).toMatchObject({ status: 'stale', reason: 'build_mismatch' })

  const digest = refusedBuild.parse(refused).generation.source.manifestDigest
  const approvalId = await imported(recorded(spans, { 'quirky.build.digest': digest }), {
    binding: { ...binding, build: { kind: 'manifest', digest } }
  })
  expect(await ask(approvalId)).toMatchObject({ coverage: { steps: { observed: 1 } } })
  // A pinned tree stays as it is, so it never says what the workspace is now.
  const pinned = { index: await pinnedIndex(workspace), requireCurrent: true }
  expect(await ask(approvalId, pinned)).toMatchObject({
    coverage: { steps: { observed: 1 } },
    workspace: 'not_checked'
  })

  host.state.disk.set('notes.ts', 'export const edited = true\n')
  const index = { generationId: await refresh() }
  expect(await ask(approvalId, { index })).toMatchObject({
    status: 'stale',
    reason: 'build_mismatch'
  })
})

it('shows nothing of a run once it was erased, also when that happens halfway', async () => {
  const { ask, call, host, imported, match, recorded, restart } = await matchedWorkspace({
    files: { ...LOOP_WORKSPACE, 'steps.json': LOOP_STEPS }
  })
  const files = [{ relativePath: 'steps.json' }]
  const approvalId = await imported(recorded([recordedSpan(1, SEND), recordedSpan(2, SEND)]))
  const answer = await match(approvalId, { files })
  expect(answer).toMatchObject({ coverage: { steps: { observed: 1 } } })
  const ids = answer.spans.slice(0, 1).map(({ id }) => id)
  expect(await call('read_observations', { approvalId, ids })).toMatchObject({
    spans: [{ id: ids[0], sequence: 1 }],
    cursor: null
  })

  host.state.beforeRead = async () => {
    host.state.beforeRead = null
    await call('erase_observations', { approvalId })
  }
  const erased = {
    matcher: 'span-steps@1',
    status: 'unavailable',
    reason: 'erased'
  }
  expect(await ask(approvalId, { files })).toEqual(erased)
  restart()
  expect(await ask(approvalId, { files })).toEqual(erased)
  expect(await call('read_observations', { approvalId, ids })).toMatchObject({ reason: 'erased' })
})

it('answers another project as if the run were not there', async () => {
  const { imported, index, recorded, run, stranger } = await matchedWorkspace()
  const approvalId = await imported(recorded([recordedSpan(1, SEND)]))
  for (const id of [approvalId, 'e'.repeat(32)]) {
    const input = { approvalId: id, index, start: LOOP_START }
    expect(await run('match_observations', input, await stranger())).toEqual({
      ok: true,
      value: { matcher: 'span-steps@1', status: 'unavailable', reason: 'approval_not_found' }
    })
  }
})

it('pages through a long run, and starts over when more spans arrive', async () => {
  const { ask, call, imported, match, recorded } = await matchedWorkspace()
  const many = Array.from({ length: 120 }, (_, at) => recordedSpan(at + 1, SEND))
  const approvalId = await imported(recorded(many))
  const seen: string[] = []
  let cursor: unknown
  let pages = 0
  do {
    const page = await match(approvalId, cursor ? { cursor } : {})
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(64 * 1024)
    expect(page).toMatchObject({ total: { steps: 7, spans: 120 } })
    seen.push(...page.steps.map(({ id }) => id), ...page.spans.map(({ id }) => id))
    pages += 1
    cursor = page.cursor
  } while (cursor)
  expect(pages).toBeGreaterThan(1)
  expect(seen).toHaveLength(127)
  expect(new Set(seen).size).toBe(127)

  const first = await match(approvalId)
  const later = { approvalId, export: { text: recorded([recordedSpan(121, SEND)]) } }
  await call('import_observations', later)
  expect(await ask(approvalId, { cursor: first.cursor })).toMatchObject({ status: 'stale' })
})

it('keeps the Pipeline attempt a run was first said to belong to', async () => {
  const { approve, call, imported, match, recorded } = await matchedWorkspace()
  const pipelineAttempt = { runId: 'run-1', stageId: 'build', attempt: 2 }
  const approvalId = await imported(recorded([recordedSpan(1, SEND)]), { pipelineAttempt })
  expect(await approve({ pipelineAttempt: { ...pipelineAttempt, attempt: 3 } })).toBe(approvalId)
  expect(await match(approvalId)).toMatchObject({
    run: { pipelineAttempt: { ...pipelineAttempt, basis: 'declared' } },
    checkOutcomes: 'unavailable'
  })
  expect(await call('erase_observations', { approvalId })).toMatchObject({
    approvals: [{ pipelineAttempt: null }]
  })
})
