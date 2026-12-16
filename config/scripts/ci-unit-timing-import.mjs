import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const UNIT_TIMING_METRIC = 'module-duration-v1'
export const UNIT_TIMING_RUN_FIELDS = ['sourceSha', 'runId', 'runAttempt']
export const UNIT_TIMING_RUNTIME_FIELDS = [
  'nodeVersion',
  'bunVersion',
  'vitestVersion',
  'platform',
  'arch'
]
const provenanceFields = [...UNIT_TIMING_RUN_FIELDS, ...UNIT_TIMING_RUNTIME_FIELDS, 'selectionMode']

export function isUnitTimingFile(file) {
  return (
    file.length > 0 &&
    !file.startsWith('/') &&
    !file.endsWith('/') &&
    !file.includes('\\') &&
    !/\/\/|(^|\/)\.{1,2}(\/|$)/.test(file) &&
    !Object.hasOwn(Object.prototype, file)
  )
}

export function importUnitTimingReports(reports, { expected = {}, allowIncomplete = false } = {}) {
  const first = reports[0]
  if (reports.length === 0 && allowIncomplete) {
    return null
  }
  const count = first?.shard?.count
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    reports.length > count ||
    (!allowIncomplete && count !== reports.length)
  ) {
    throw new Error('Expected exactly one complete unit shard set')
  }
  const indices = new Set()
  const timings = Object.create(null)
  let files = 0
  for (const report of reports) {
    if (
      report?.metric !== UNIT_TIMING_METRIC ||
      ![undefined, 'full', 'shadow'].includes(report.selectionMode) ||
      report.status !== 'passed' ||
      report.unhandledErrors !== 0 ||
      !UNIT_TIMING_RUN_FIELDS.every((field) => first[field]) ||
      !first.nodeVersion ||
      provenanceFields.some(
        (field) =>
          report[field] !== first[field] ||
          (expected[field] !== undefined && report[field] !== expected[field])
      )
    ) {
      throw new Error(
        'Unit timing reports must come from one successful full source/run/runtime version'
      )
    }
    const index = report.shard?.index
    if (
      report.shard?.count !== count ||
      !Number.isInteger(index) ||
      index < 1 ||
      index > count ||
      indices.has(index)
    ) {
      throw new Error('Duplicate or invalid unit shard index')
    }
    indices.add(index)
    if (!report.timings || typeof report.timings !== 'object' || Array.isArray(report.timings)) {
      throw new Error('Invalid unit timings')
    }
    for (const [file, duration] of Object.entries(report.timings)) {
      if (
        !isUnitTimingFile(file) ||
        Object.hasOwn(timings, file) ||
        !Number.isSafeInteger(duration) ||
        duration <= 0
      ) {
        throw new Error(`Duplicate or invalid unit timing: ${file}`)
      }
      timings[file] = duration
      files++
    }
  }
  if (files === 0) {
    throw new Error('No unit timing evidence')
  }
  if (reports.length < count) {
    return null
  }
  return {
    ...Object.fromEntries(
      [...UNIT_TIMING_RUN_FIELDS, ...UNIT_TIMING_RUNTIME_FIELDS]
        .filter((field) => first[field] !== undefined)
        .map((field) => [field, first[field]])
    ),
    metric: UNIT_TIMING_METRIC,
    // Per-module measurements already include setup, imports and environment startup.
    overheadMs: 0,
    timings: Object.fromEntries(
      Object.keys(timings)
        .sort()
        .map((file) => [file, timings[file]])
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory, output] = process.argv.slice(2)
  if (!directory || !output) {
    throw new Error('Usage: ci-unit-timing-import.mjs ARTIFACT_DIRECTORY BASELINE_JSON')
  }
  const reports = readdirSync(directory, { recursive: true })
    .filter((file) => file.endsWith('unit-timings.json'))
    .map((file) => JSON.parse(readFileSync(join(directory, file), 'utf8')))
  const baseline = JSON.parse(readFileSync(output, 'utf8'))
  baseline.unit = importUnitTimingReports(reports)
  writeFileSync(output, `${JSON.stringify(baseline, null, 2)}\n`)
}
