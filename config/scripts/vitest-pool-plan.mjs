import { matchesGlob } from 'node:path'
import { readPinnedUnitPlan } from './ci-unit-plan-evidence.mjs'

export const SOURCE_PATH = /^src\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.ts$/

export function poolTestPath(file) {
  return (
    typeof file === 'string' &&
    SOURCE_PATH.test(file) &&
    file.endsWith('.test.ts') &&
    !file.split('/').includes('node_modules')
  )
}

export function readPlannedVitestPoolFiles(env = process.env) {
  if (env.CI !== 'true' || env.QUIRKY_BALANCE_UNIT_SHARDS !== '1') {
    return []
  }
  const plan = readPinnedUnitPlan(env)
  if (!plan) {
    return []
  }
  const discovered = new Set(Array.isArray(plan.executionFiles) ? plan.executionFiles : [])
  const eligible = plan.poolFiles
  if (
    !Array.isArray(plan.executionFiles) ||
    !Array.isArray(eligible) ||
    new Set(eligible).size !== eligible.length ||
    !eligible.every((file) => poolTestPath(file) && discovered.has(file))
  ) {
    throw new Error('Unit selection plan has invalid Vitest pool files')
  }
  return eligible
}

export function ordinaryVitestPoolFiles(files, nodeRuntimePatterns, measurements) {
  const literals = new Set(measurements)
  const globs = []
  for (const pattern of nodeRuntimePatterns) {
    if (/[*?{[]/.test(pattern)) {
      globs.push(pattern)
    } else {
      literals.add(pattern)
    }
  }
  return files.filter(
    (file) => !literals.has(file) && !globs.some((pattern) => matchesGlob(file, pattern))
  )
}
