import assert from 'node:assert/strict'
import test from 'node:test'
import {
  passesUiEvidence,
  passedUiSpecs,
  isUiEvidenceRun,
  isUiEvidenceDiff,
  coveredUiSurfaces,
  latestUiJobs,
  uiArtifactMatches
} from './ci-ui-evidence.mjs'

const surface = 'src/renderer/src/workspace/Panel.tsx'
const spec = 'tests/e2e/workspace-panel.spec.ts'
const screenshot = 'e2e-ui-screenshots-1-attempt-2'
const sha = 'a'.repeat(40)
const entry = { sourceSha: sha, specs: [spec], artifacts: [screenshot], surfaces: [surface] }
const lane = { sourceSha: sha, specs: [spec], artifacts: [screenshot] }

test('a passing workflow and a live screenshot must prove each claimed spec in its lane', () => {
  assert.equal(
    isUiEvidenceRun({
      event: 'workflow_dispatch',
      path: '.github/workflows/e2e.yml@refs/heads/main',
      status: 'completed',
      conclusion: 'success',
      run_attempt: 2
    }),
    true
  )
  assert.equal(
    isUiEvidenceRun({
      event: 'workflow_dispatch',
      path: '.github/workflows/e2e.yml',
      status: 'completed',
      conclusion: 'failure',
      run_attempt: 2
    }),
    false
  )
  assert.equal(
    isUiEvidenceRun({
      event: 'workflow_dispatch',
      path: '.github/workflows/misc.yml',
      status: 'completed',
      conclusion: 'success',
      run_attempt: 2
    }),
    false
  )
  assert.equal(passesUiEvidence(entry, [lane]), true)
  assert.equal(passesUiEvidence(entry, [{ ...lane, sourceSha: 'b'.repeat(40) }]), false)
  assert.equal(
    passesUiEvidence(entry, [
      { ...lane, specs: [] },
      { ...lane, artifacts: [] }
    ]),
    false
  )
  assert.equal(passesUiEvidence(entry, [{ ...lane, artifacts: ['other'] }]), false)
})

test('successful untouched lanes keep their evidence, but a retried lane must supply its own', () => {
  const laneJob = (index, attempt, conclusion = 'success') => ({
    name: `changed e2e specs ${index}/2`,
    run_id: 17,
    run_attempt: attempt,
    head_sha: sha,
    status: 'completed',
    conclusion,
    started_at: '2026-12-29T10:00:00Z',
    completed_at: '2026-12-29T10:15:00Z',
    steps: [
      { name: 'Run changed E2E specs', conclusion: 'success' },
      { name: 'Record the tested source and passing rendered specs', conclusion: 'success' },
      { name: 'Publish UI evidence manifest', conclusion: 'success' },
      { name: 'Upload targeted UI screenshots', conclusion: 'success' }
    ]
  })
  const run = { id: 17, run_attempt: 2, head_sha: sha }
  const jobs = latestUiJobs(run, [laneJob(1, 1), laneJob(2, 1, 'failure'), laneJob(2, 2)])
  const artifact = (name, createdAt = '2026-12-29T10:12:00Z') => ({
    name,
    expired: false,
    size_in_bytes: 42,
    created_at: createdAt
  })
  assert.equal(uiArtifactMatches(jobs.get(1), artifact('e2e-ui-proof-1-attempt-1')), true)
  assert.equal(uiArtifactMatches(jobs.get(2), artifact('e2e-ui-proof-2-attempt-2')), true)
  assert.equal(uiArtifactMatches(jobs.get(2), artifact('e2e-ui-proof-2-attempt-1')), false)
  assert.equal(
    uiArtifactMatches(jobs.get(2), artifact('e2e-ui-screenshots-1-attempt-1'), true),
    false
  )
  assert.equal(
    uiArtifactMatches(jobs.get(2), artifact('appearance-screenshots-lane-2'), true),
    false
  )
  assert.equal(
    uiArtifactMatches(jobs.get(2), artifact('e2e-ui-screenshots-2-attempt-2'), true),
    true
  )
  assert.equal(
    uiArtifactMatches(jobs.get(1), artifact('e2e-ui-proof-1-attempt-1', '2026-12-29T10:17:00Z')),
    false
  )
  assert.equal(
    uiArtifactMatches(
      jobs.get(1),
      { ...artifact('e2e-ui-screenshots-1-attempt-1'), expired: true },
      true
    ),
    false
  )
  assert.equal(latestUiJobs(run, [laneJob(1, 1), laneJob(1, 2, 'failure')]).has(1), false)
  assert.throws(() => latestUiJobs(run, [laneJob(1, 1), laneJob(1, 1)]), /Ambiguous/)
  assert.throws(() => latestUiJobs(run, [{ ...laneJob(1, 1), run_id: 99 }]), /Invalid E2E lane/)
})

test('the proof producer does not count skipped cases or expected failures as rendered results', () => {
  const makeSpec = (file, status, result) => ({
    file,
    specs: [{ tests: [{ status, results: [{ status: result }] }] }]
  })
  const report = {
    suites: [
      makeSpec('workspace-panel.spec.ts', 'expected', 'passed'),
      makeSpec('skipped.spec.ts', 'skipped', 'skipped'),
      makeSpec('expected-failure.spec.ts', 'expected', 'failed'),
      makeSpec('untargeted.spec.ts', 'expected', 'passed')
    ]
  }
  assert.deepEqual(
    passedUiSpecs(report, [
      spec,
      'tests/e2e/skipped.spec.ts',
      'tests/e2e/expected-failure.spec.ts'
    ]),
    [spec]
  )
})

test('an unrelated passing spec cannot claim a changed Storybook browser spec', () => {
  const storybookSpec = 'tests/e2e/storybook-mobile.spec.ts'
  const tracked = new Set([spec, storybookSpec])
  const surfaces = new Set([surface, storybookSpec])
  assert.deepEqual(
    coveredUiSurfaces({ ...entry, surfaces: [surface, storybookSpec] }, surfaces, tracked),
    [surface]
  )
  assert.deepEqual(coveredUiSurfaces({ ...entry, specs: [storybookSpec] }, surfaces, tracked), [
    surface,
    storybookSpec
  ])
})

test('recording prior successful evidence may change the scoreboard but not the tested tree', () => {
  assert.equal(isUiEvidenceDiff(['config/ui-scoreboard.json']), true)
  assert.equal(isUiEvidenceDiff(['config/ui-scoreboard.json', surface]), false)
  assert.equal(isUiEvidenceDiff(['config/ui-scoreboard.json', 'pnpm-lock.yaml']), false)
})
