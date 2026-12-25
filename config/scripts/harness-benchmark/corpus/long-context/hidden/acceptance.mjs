// hidden-check-canary: b96d2f7a-0c48-4e35-a1f9-63d85c0e7b18
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { DOCUMENTED_LIMITS, effectiveConcurrency, errorBackoffMs, pulseDelayMs } = await import(
  new URL('../src/documented-limits.ts', import.meta.url).href
)

test('states the watcher limits', () => {
  assert.deepEqual(
    [
      DOCUMENTED_LIMITS.workspaceLeaseRenewalMs,
      DOCUMENTED_LIMITS.idleWorkerGraceMs,
      DOCUMENTED_LIMITS.staleCheckReissues,
      DOCUMENTED_LIMITS.laneNodesPerSession,
      DOCUMENTED_LIMITS.shutdownDrainMs
    ],
    [30_000, 120_000, 3, 5, 1_500]
  )
})

test('states the report sizes', () => {
  assert.deepEqual(
    [
      DOCUMENTED_LIMITS.roleReportBytes,
      DOCUMENTED_LIMITS.ownerInterventionBytes,
      DOCUMENTED_LIMITS.ownerBriefBytes
    ],
    [262_144, 65_536, 32_768]
  )
})

test('tells the leases of each request owner apart', () => {
  assert.deepEqual(
    [
      DOCUMENTED_LIMITS.botDeliveryLeaseMs,
      DOCUMENTED_LIMITS.workstreamScopeLeaseMs,
      DOCUMENTED_LIMITS.issueReconcilingAttentionMs,
      DOCUMENTED_LIMITS.pluginJobLeaseMs
    ],
    [120_000, 3_600_000, 600_000, 60_000]
  )
})

test('states the plugin and local build limits', () => {
  assert.deepEqual(
    [
      DOCUMENTED_LIMITS.versionAnswerMs,
      DOCUMENTED_LIMITS.localBuildMs,
      DOCUMENTED_LIMITS.windowReloadAnswerMs
    ],
    [5_000, 1_200_000, 20_000]
  )
})

test('paces every tier', () => {
  assert.deepEqual(['active', 'idle', 'stopped'].map(pulseDelayMs), [60_000, 300_000, null])
})

test('doubles the error backoff up to its ceiling', () => {
  assert.deepEqual(
    [1, 2, 5, 6, 60].map(errorBackoffMs),
    [30_000, 60_000, 480_000, 900_000, 900_000]
  )
})

test('clamps a folder workspace and applies the default', () => {
  assert.equal(effectiveConcurrency(undefined, 'worktree'), 3)
  assert.equal(effectiveConcurrency(8, 'repo'), 8)
  assert.equal(effectiveConcurrency(8, 'folder'), 1)
  assert.equal(effectiveConcurrency(undefined, 'folder'), 1)
})
