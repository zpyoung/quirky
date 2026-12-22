import { expect, it } from 'vitest'
import { balanceFiles } from './ci-shard-assignment.mjs'
import { UNIT_PLAN_VERSION, unitPlanDigest } from './ci-unit-plan-evidence.mjs'
import { reviewUnitSelection } from './ci-unit-selection-review.mjs'

const run = { sourceSha: 'sha', runId: '1', runAttempt: '2' }
const baselineSha256 = 'a'.repeat(64)

function evidence(
  mode,
  {
    files = ['a', 'b'],
    count = mode === 'selected' ? 1 : 2,
    failing,
    planned = true,
    integration = false,
    candidates,
    arches
  } = {}
) {
  const candidateFiles = candidates ?? (mode === 'full' ? files : files.slice(0, 1))
  const executionFiles = mode === 'selected' ? candidateFiles : files
  const baseSha = planned ? 'base' : null
  const planBytes = planned
    ? JSON.stringify({
        ...run,
        runAttempt: '1',
        version: UNIT_PLAN_VERSION,
        mode,
        baseSha,
        baselineSha256,
        selectionAvailable: mode !== 'full',
        candidateFiles,
        executionFiles,
        files,
        shards: Array.from({ length: count }, (_, index) => ({
          index: index + 1,
          count,
          ...(integration && index === 0 ? { lane: 'integration' } : {})
        }))
      })
    : null
  const assignment = balanceFiles(executionFiles, count, {})
  return assignment.shards.map((shard, index) => ({
    assignment: {
      ...run,
      ...assignment,
      baselineSha256,
      baseSha,
      planSha256: planBytes ? unitPlanDigest(planBytes) : null,
      selectionMode: mode,
      selectedShard: index + 1
    },
    discovery: { ...run, files },
    planBytes,
    timing: {
      ...run,
      nodeVersion: '24.21.0',
      bunVersion: '1.4.3',
      vitestVersion: '5.1.0',
      platform: 'linux',
      arch: arches?.[index] ?? 'x64',
      metric: 'module-duration-v1',
      selectionMode: mode,
      status: shard.files.includes(failing) ? 'failed' : 'passed',
      unhandledErrors: 0,
      shard: { index: index + 1, count },
      timings: Object.fromEntries(shard.files.map((file) => [file, 100])),
      results: Object.fromEntries(
        shard.files.map((file) => [file, file === failing ? 'failed' : 'passed'])
      )
    }
  }))
}

it('does not present a full fallback as selection-validation evidence', () => {
  expect(reviewUnitSelection(evidence('full'))[0]).toMatchObject({
    executionVerified: true,
    completeFullRun: true,
    selectionEvaluated: false
  })
})

it('reports a failure the selected set would omit in a verified shadow run', () => {
  expect(reviewUnitSelection(evidence('shadow', { failing: 'b' }))[0]).toMatchObject({
    executionVerified: true,
    completeFullRun: true,
    selectionEvaluated: true,
    missedFailures: ['b'],
    potentiallyOmittedWorkerMs: 100
  })
})

it('only accepts complete, matching timing and discovery from the requested worker attempt', () => {
  const [a, b] = evidence('shadow')
  for (const rows of [
    [a],
    [a, a],
    [a, { ...b, timing: { ...b.timing, runAttempt: '1' } }],
    [a, { ...b, timing: { ...b.timing, unhandledErrors: 1 } }],
    [a, { ...b, timing: { ...b.timing, status: 'interrupted' } }],
    [a, { ...b, timing: { ...b.timing, timings: { a: 100 }, results: { a: 'passed' } } }],
    [a, { ...b, assignment: { ...b.assignment, planSha256: 'wrong-artifact' } }],
    [a, { ...b, discovery: { ...b.discovery, files: ['a', 'c'] } }]
  ]) {
    expect(reviewUnitSelection(rows).every((row) => !row.selectionEvaluated)).toBe(true)
  }
  expect(
    reviewUnitSelection([a, b], { expected: { ...run, runAttempt: '3' } })[0].completeFullRun
  ).toBe(false)
})

it('requires every assignment in a configured ten-shard full run', () => {
  const files = Array.from({ length: 10 }, (_, index) => `retained-${index}.test.ts`)
  const records = evidence('full', { files, count: 10 })
  expect(reviewUnitSelection(records)[0].completeFullRun).toBe(true)
  expect(reviewUnitSelection(records.slice(0, -1))[0]).toMatchObject({
    completeFullRun: false,
    executionVerified: false,
    partial: true
  })
  expect(reviewUnitSelection([records[0], records[0]])[0].partial).not.toBe(true)
})

it('compares a verified selected run with its same-source, same-runtime full reference', () => {
  const selected = evidence('selected')
  const reference = evidence('full', { failing: 'b', planned: false })
  expect(reviewUnitSelection(selected)[0]).toMatchObject({
    executionVerified: true,
    completeFullRun: false,
    selectionEvaluated: false
  })
  expect(reviewUnitSelection(selected, { reference })[0]).toMatchObject({
    matchedReference: true,
    completeFullRun: true,
    selectionEvaluated: true,
    missedFailures: ['b'],
    measuredWorkerMs: 200,
    potentiallyOmittedWorkerMs: 100,
    selectedWorkerMs: 100
  })
  const otherBun = reference.map((row) => ({
    ...row,
    timing: { ...row.timing, bunVersion: '1.4.4' }
  }))
  const otherDiscovery = evidence('full', { files: ['a', 'c'], planned: false })
  for (const mismatched of [otherBun, otherDiscovery, reference.slice(0, -1)]) {
    expect(reviewUnitSelection(selected, { reference: mismatched })[0].matchedReference).toBe(false)
  }
})

it('keeps mixed ARM ordinary and x64 integration shadow shards in one verified run', () => {
  const records = evidence('shadow', { integration: true, failing: 'b', arches: ['x64', 'arm64'] })
  for (const rows of [records, records.toReversed()]) {
    const review = reviewUnitSelection(rows)
    expect(review).toHaveLength(1)
    expect(review[0]).toMatchObject({
      executionVerified: true,
      completeFullRun: true,
      selectionEvaluated: true,
      missedFailures: ['b'],
      potentiallyOmittedWorkerMs: 100
    })
  }
})

it('verifies a complete mixed-arch selected plan', () => {
  const records = evidence('selected', {
    files: ['a', 'b', 'c'],
    candidates: ['a', 'b'],
    count: 2,
    integration: true,
    arches: ['x64', 'arm64']
  })
  expect(reviewUnitSelection(records)).toHaveLength(1)
  expect(reviewUnitSelection(records)[0]).toMatchObject({
    executionVerified: true,
    completeFullRun: false,
    selectionEvaluated: false
  })
})

it('rejects mixed runs with mismatched roles, runtimes or missing shards', () => {
  const mixed = evidence('shadow', { integration: true, arches: ['x64', 'arm64'] })
  const cases = [
    evidence('shadow', { integration: true, arches: ['arm64', 'arm64'] }),
    evidence('shadow', {
      integration: true,
      files: ['a', 'b', 'c'],
      count: 3,
      arches: ['x64', 'arm64', 'x64']
    }),
    mixed.slice(0, -1),
    [mixed[0], mixed[0]],
    mixed.map((row, index) =>
      index === 0 ? { ...row, timing: { ...row.timing, bunVersion: '9.9.9' } } : row
    )
  ]
  for (const rows of cases) {
    expect(
      reviewUnitSelection(rows).every((row) => !row.executionVerified && !row.selectionEvaluated)
    ).toBe(true)
  }
  expect(reviewUnitSelection(mixed.slice(0, -1))[0]).toMatchObject({ partial: true })
})

it('does not match a mixed selected run against a differently laid out reference', () => {
  const selected = evidence('selected', {
    files: ['a', 'b', 'c'],
    candidates: ['a', 'b'],
    count: 2,
    integration: true,
    arches: ['x64', 'arm64']
  })
  const files = ['a', 'b', 'c']
  const homogeneous = evidence('full', { files, planned: false })
  const mixedReference = evidence('full', { files, integration: true, arches: ['x64', 'arm64'] })
  for (const reference of [homogeneous, mixedReference]) {
    expect(reviewUnitSelection(selected, { reference })[0].matchedReference).toBe(false)
  }
})
