import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { isWorkflowPath, workflowContractFiles } from './ci-unit-files-workflow-contracts.mjs'

export const UNIT_PLAN_VERSION = 3

export function requireWorkflowContracts(paths, discovered) {
  const required = workflowContractFiles(paths)
  const missing = required.filter((file) => !discovered.has(file))
  if (missing.length) {
    throw new Error(`Missing required workflow contracts: ${missing.join(', ')}`)
  }
  return required
}

export function unitPlanDigest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function readPinnedUnitPlan(env = process.env) {
  if (!env.QUIRKY_UNIT_SELECTION_PLAN_SHA256) {
    return undefined
  }
  const bytes = readFileSync(env.QUIRKY_UNIT_SELECTION_PLAN ?? 'ci-shards/unit-selection.json')
  if (unitPlanDigest(bytes) !== env.QUIRKY_UNIT_SELECTION_PLAN_SHA256) {
    throw new Error('Unit selection artifact differs from the plan published by CI')
  }
  const plan = JSON.parse(bytes)
  if (
    !env.QUIRKY_UNIT_EXPECTED_MODE ||
    plan.mode !== env.QUIRKY_UNIT_EXPECTED_MODE ||
    plan.sourceSha !== env.QUIRKY_SHARD_SOURCE_SHA ||
    plan.runId !== env.GITHUB_RUN_ID
  ) {
    throw new Error('Unit selection plan provenance differs from this shard')
  }
  return plan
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
    plan.shards.some(
      (shard, index) =>
        shard?.count !== count ||
        shard?.index !== index + 1 ||
        (shard.lane !== undefined &&
          (mode === 'selected' || index !== 0 || shard.lane !== 'integration'))
    )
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
    !Array.isArray(plan.workflowPaths) ||
    !plan.workflowPaths.every((file) => typeof file === 'string' && isWorkflowPath(file)) ||
    new Set(plan.workflowPaths).size !== plan.workflowPaths.length
  ) {
    throw new Error('Invalid workflow contract path evidence')
  }
  const required = requireWorkflowContracts(plan.workflowPaths, discovered)
  if (
    !sameUnitFiles(required, plan.workflowContracts) ||
    (required.length > 0 &&
      (!Array.isArray(candidates) ||
        !Array.isArray(execution) ||
        required.some((file) => !candidates.includes(file) || !execution.includes(file))))
  ) {
    throw new Error('Unit selection plan does not cover required workflow contracts')
  }
  if (
    !Array.isArray(candidates) ||
    candidates.length === 0 ||
    candidates.some((file) => !discovered.has(file)) ||
    (mode !== 'full' &&
      (!baseSha ||
        plan.selectionAvailable !== true ||
        new Set(candidates).size !== candidates.length)) ||
    (mode === 'full' && (plan.selectionAvailable !== false || !sameUnitFiles(files, candidates))) ||
    !sameUnitFiles(mode === 'selected' ? candidates : files, execution) ||
    execution.length < count
  ) {
    throw new Error('Unit selection plan does not cover its required files')
  }
  return plan
}
