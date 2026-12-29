import { dirname, join, relative } from 'node:path'
import { existsSync } from 'node:fs'
import RuntimeSequencer from './vitest-runtime-sequencer.mjs'
import {
  balanceFiles,
  balanceUnitFiles,
  readTimingBaseline,
  writeAssignment
} from './ci-shard-assignment.mjs'
import { readPinnedUnitPlan, validateUnitPlan } from './ci-unit-plan-evidence.mjs'

function loadPlan(files, count, baselineSha256) {
  const env = process.env
  const mode = env.QUIRKY_UNIT_EXPECTED_MODE || 'full'
  const planSha256 = env.QUIRKY_UNIT_SELECTION_PLAN_SHA256 || null
  const baseSha = env.QUIRKY_UNIT_SELECTION_BASE_SHA || null
  if (!planSha256) {
    if (mode !== 'full' || baseSha) {
      throw new Error(`Unit selection plan is required for ${mode} execution`)
    }
    return { mode, planSha256, baseSha, files, reason: 'Full suite requested without a plan' }
  }
  const plan = validateUnitPlan(readPinnedUnitPlan(env), {
    sourceSha: env.QUIRKY_SHARD_SOURCE_SHA,
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
    baseSha,
    mode,
    baselineSha256,
    files,
    count
  })
  return { mode, planSha256, baseSha, files: plan.executionFiles, reason: plan.reason }
}

export default class TimingSequencer extends RuntimeSequencer {
  async shard(specs) {
    const { index, count } = this.ctx.config.shard
    if (!Number.isInteger(index) || index < 1 || index > count) {
      throw new Error('Invalid unit shard index')
    }
    const key = (spec) => relative(this.ctx.config.root, spec.moduleId).replaceAll('\\', '/')
    // Never fetch weights per worker. A retry must use the original planner's exact snapshot.
    const weights = join(
      dirname(process.env.QUIRKY_UNIT_SELECTION_PLAN ?? 'ci-shards/unit-selection.json'),
      'unit-weights.json'
    )
    const weightsPath =
      process.env.QUIRKY_UNIT_SELECTION_PLAN_SHA256 && existsSync(weights) ? weights : undefined
    const baseline = (this.timingBaseline ??= readTimingBaseline('unit', weightsPath))
    const selection = loadPlan(specs.map(key), count, baseline.baselineSha256)
    const balance = selection.mode === 'selected' ? balanceFiles : balanceUnitFiles
    const assignment = balance(selection.files, count, baseline.timings, baseline.overheadMs)
    writeAssignment(process.env.QUIRKY_SHARD_MANIFEST ?? 'ci-shards/unit-assignment.json', {
      ...assignment,
      baselineSha256: baseline.baselineSha256,
      selectedShard: index,
      selectionMode: selection.mode,
      selectionReason: selection.reason,
      planSha256: selection.planSha256,
      baseSha: selection.baseSha
    })
    const selected = new Set(assignment.shards[index - 1].files)
    return specs.filter((spec) => selected.has(key(spec)))
  }
}
