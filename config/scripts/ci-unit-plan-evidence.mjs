import { createHash } from 'node:crypto'

export const UNIT_PLAN_VERSION = 2

export function unitPlanDigest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function unitShardMatrix(count) {
  return Array.from({ length: count }, (_, index) => ({ index: index + 1, count }))
}

export function sameUnitFiles(expected, actual) {
  if (!Array.isArray(expected) || !Array.isArray(actual) || expected.length !== actual.length) {
    return false
  }
  const remaining = new Set(expected)
  return remaining.size === expected.length && actual.every((file) => remaining.delete(file))
}

export function validateUnitPlan(
  plan,
  { sourceSha, runId, runAttempt, baseSha, mode, baselineSha256, files, count }
) {
  if (
    plan?.version !== UNIT_PLAN_VERSION ||
    !sourceSha ||
    plan.sourceSha !== sourceSha ||
    !runId ||
    plan.runId !== runId ||
    !/^[1-9]\d*$/.test(plan.runAttempt) ||
    !/^[1-9]\d*$/.test(runAttempt) ||
    Number(plan.runAttempt) > Number(runAttempt) ||
    plan.baseSha !== baseSha ||
    plan.baselineSha256 !== baselineSha256 ||
    plan.mode !== mode ||
    !['selected', 'shadow', 'full'].includes(mode)
  ) {
    throw new Error('Unit selection plan provenance differs from this shard')
  }
  if (
    !Array.isArray(plan.shards) ||
    plan.shards.length !== count ||
    plan.shards.some((shard, index) => shard?.count !== count || shard?.index !== index + 1)
  ) {
    throw new Error('Unit selection plan matrix differs from this shard')
  }
  if (!sameUnitFiles(files, plan.files)) {
    throw new Error('Unit selection plan discovery differs from Vitest discovery')
  }
  const discovered = new Set(files)
  const candidates = plan.candidateFiles
  const execution = plan.executionFiles
  if (
    !Array.isArray(candidates) ||
    candidates.length === 0 ||
    candidates.some((file) => !discovered.has(file)) ||
    (mode !== 'full' &&
      (!baseSha ||
        plan.selectionAvailable !== true ||
        candidates.length >= files.length ||
        new Set(candidates).size !== candidates.length)) ||
    (mode === 'full' && (plan.selectionAvailable !== false || !sameUnitFiles(files, candidates))) ||
    !sameUnitFiles(mode === 'selected' ? candidates : files, execution) ||
    execution.length < count
  ) {
    throw new Error('Unit selection plan does not cover its required files')
  }
  return plan
}
