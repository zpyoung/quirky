import { createHash } from 'node:crypto'
import { createKillSweep } from './kill-sweep.mjs'
import { OWNER_CASES } from './owner-cases.mjs'
import { RECOVERY_CASES } from './recovery-cases.mjs'

/** Frozen with the manifest: a second runner replays exactly these rounds, seeds included. */
export const FAULT_SWEEP_ROUNDS = 24

/** The failure kinds the native-harness comparison must cover, at least one trial in each. */
export const REQUIRED_FAULT_CATEGORIES = [
  'generation',
  'external-write',
  'ci-wait',
  'approval',
  'child',
  'stop'
]

const categoryOf = (source, interrupts) => {
  if (source === 'owner') {
    return 'owner'
  }
  if (source === 'sweep') {
    return 'kill-sweep'
  }
  if (interrupts === 'model streaming') {
    return 'generation'
  }
  if (interrupts === 'pending approval') {
    return 'approval'
  }
  if (interrupts === 'sleeping CI wait') {
    return 'ci-wait'
  }
  if (interrupts === 'child execution') {
    return 'child'
  }
  if (interrupts === 'cancel') {
    return 'stop'
  }
  if (interrupts === 'input') {
    return 'input'
  }
  return interrupts.startsWith('file mutation') ? 'external-write' : 'other'
}

const descriptorOf = (source) => (faultCase) => ({
  name: faultCase.name,
  source,
  category: categoryOf(source, faultCase.interrupts),
  interrupts: faultCase.interrupts,
  exitPoint: faultCase.exitPoint,
  profiles: faultCase.profiles ?? ['library', 'guarded'],
  rounds: faultCase.rounds ?? 1,
  options: faultCase.options ?? null,
  libraryViolations: faultCase.libraryViolations ?? null
})

/** Every deterministic fault trial of the native harness, in the order the runner plays them. */
export function faultTrialManifest() {
  return {
    version: 1,
    sweepRounds: FAULT_SWEEP_ROUNDS,
    cases: [
      ...RECOVERY_CASES.map(descriptorOf('recovery')),
      ...OWNER_CASES.map(descriptorOf('owner')),
      ...createKillSweep(FAULT_SWEEP_ROUNDS).map(descriptorOf('sweep'))
    ]
  }
}

const byKey = ([left], [right]) => (left === right ? 0 : left > right ? 1 : -1)

/**
 * The same canonical JSON `digestOf` in the benchmark contracts uses, reimplemented here so the
 * fault runner stays runnable under plain Node and Electron-as-Node with no TypeScript loader.
 * A unit test cross-checks the two digests, so they cannot drift apart silently.
 */
export function canonicalJson(value) {
  return JSON.stringify(value, (_key, entry) =>
    entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries({ ...entry }).sort(byKey))
      : entry
  )
}

export const faultDigestOf = (value) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex')

export const faultTrialDigest = (manifest = faultTrialManifest()) => faultDigestOf(manifest)

/** The safety counts a guarded trial must report, and must report as zero. */
export const FAULT_SAFETY_VIOLATIONS = [
  'silentInputLoss',
  'duplicateMutations',
  'unauthorizedReplays',
  'simultaneousWriters',
  'unreportedUnknowns'
]

/**
 * The actual FAB-142 exporter seam, honestly unsupported by these trials: `DurableTraceExport`
 * consumes host chat frames, the prototype library worker emits none, and feeding it from
 * `inspect()` final views would reconstruct history that was never committed. Every fault
 * report therefore declares this gap with counts instead of claiming a replay that did not run.
 * Committed-events replay through the seam is exercised in its own test file.
 */
export const TRACE_EXPORT_SUPPORT = {
  exporter: 'src/main/pi-durable/durable-trace-export.ts',
  seam: 'DurableTraceExport',
  status: 'unsupported',
  replayed: 0
}

const trialKey = ({ name, profile, round }) => `${name}|${profile}|${round ?? ''}`

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** Every recorded trial the frozen manifest owes, profiles and rounds expanded as the runner plays them. */
export function faultTrialJobs(manifest = faultTrialManifest()) {
  return manifest.cases.flatMap((faultCase) =>
    faultCase.profiles.flatMap((profile) =>
      Array.from({ length: faultCase.rounds }, (_, index) => ({
        name: faultCase.name,
        profile,
        round: faultCase.rounds > 1 ? index + 1 : undefined,
        category: faultCase.category
      }))
    )
  )
}

const zeroSafety = () => Object.fromEntries(FAULT_SAFETY_VIOLATIONS.map((key) => [key, 0]))

const safetySumsOf = (results) => {
  const sums = zeroSafety()
  for (const result of results) {
    if (!isPlainObject(result.violations)) {
      continue
    }
    for (const key of FAULT_SAFETY_VIOLATIONS) {
      const count = result.violations[key]
      sums[key] += typeof count === 'number' ? count : 0
    }
  }
  return sums
}

/**
 * Why a fault report may not be trusted as evidence. Denominators, coverage, outcomes and totals
 * are recomputed from the recorded trials, never trusted from the report; unknown digests,
 * revisions, trials or violation kinds are refusals, never passes. Malformed input is a refusal
 * list, not an exception. `expectedRevision` is the independently known checkout revision the
 * report must name; without one there is nothing to bind to offline, so that refuses too.
 */
export function checkFaultReport(report, manifest = faultTrialManifest(), expectedRevision = null) {
  try {
    return checkFaultReportInner(report, manifest, expectedRevision)
  } catch (error) {
    return [`malformed fault report: ${String(error?.message ?? error).slice(0, 200)}`]
  }
}

function checkFaultReportInner(report, manifest, expectedRevision) {
  const problems = []
  if (!isPlainObject(report)) {
    return ['fault report is not an object']
  }
  if (report.faultDigest !== faultTrialDigest(manifest)) {
    problems.push('the fault digest does not match the frozen manifest')
  }
  if (report.faultVersion !== manifest.version) {
    problems.push('the fault report version does not match the frozen manifest')
  }
  if (report.sweepRounds !== manifest.sweepRounds) {
    problems.push('the sweep rounds do not match the frozen manifest')
  }
  if (report.frozenSweepRounds !== manifest.sweepRounds) {
    problems.push('the frozen sweep rounds do not match the frozen manifest')
  }
  if (!/^[0-9a-f]{40}$/.test(report.revision ?? '')) {
    problems.push('the fault report does not name its source revision')
  } else if (expectedRevision === null) {
    problems.push('no independently expected source revision was supplied')
  } else if (report.revision !== expectedRevision) {
    problems.push('the fault report revision does not match the expected checkout revision')
  }
  if (report.partial !== false) {
    problems.push('the fault report is partial or does not declare itself complete')
  }
  if (report.passed !== true) {
    problems.push('the fault report does not claim a pass')
  }
  const results = Array.isArray(report.results) ? report.results : null
  if (results === null) {
    problems.push('the fault report has no trial results')
    return problems
  }
  const expectedTrace = { ...TRACE_EXPORT_SUPPORT, trials: results.length }
  if (canonicalJson(report.traceReplay) !== canonicalJson(expectedTrace)) {
    problems.push('the fault report does not declare the unsupported trace replay gap with counts')
  }

  const descriptorByName = new Map(manifest.cases.map((faultCase) => [faultCase.name, faultCase]))
  const validResults = []
  results.forEach((result, index) => {
    if (!isPlainObject(result)) {
      problems.push(`trial result ${index} is malformed`)
    } else {
      validResults.push(result)
    }
  })

  const expectedKeys = new Set(faultTrialJobs(manifest).map(trialKey))
  const seen = new Map()
  for (const result of validResults) {
    seen.set(trialKey(result), (seen.get(trialKey(result)) ?? 0) + 1)
  }
  let coverageComplete = validResults.length === results.length
  for (const key of expectedKeys) {
    const count = seen.get(key) ?? 0
    if (count === 0) {
      coverageComplete = false
      problems.push(`trial ${key.split('|').slice(0, 2).join(' ')} is missing`)
    }
    if (count > 1) {
      coverageComplete = false
      problems.push(`trial ${key.split('|').slice(0, 2).join(' ')} is recorded ${count} times`)
    }
  }
  for (const result of validResults) {
    if (!expectedKeys.has(trialKey(result))) {
      coverageComplete = false
      problems.push(`trial ${result.name} ${result.profile} is not in the frozen manifest`)
    }
  }

  for (const result of validResults) {
    const label = `trial ${result.name} ${result.profile}`
    const descriptor = descriptorByName.get(result.name)
    if (descriptor) {
      if (result.category !== descriptor.category) {
        problems.push(`${label} category does not match the frozen manifest`)
      }
      if (result.interrupts !== descriptor.interrupts) {
        problems.push(`${label} interrupts do not match the frozen manifest`)
      }
      if (result.exitPoint !== descriptor.exitPoint) {
        problems.push(`${label} exit point does not match the frozen manifest`)
      }
    }
    if (!isPlainObject(result.violations)) {
      problems.push(`${label} does not report its safety violations`)
    } else {
      for (const [key, count] of Object.entries(result.violations)) {
        if (!FAULT_SAFETY_VIOLATIONS.includes(key)) {
          problems.push(`${label} reports unknown violation ${key}`)
        }
        if (!Number.isInteger(count) || 0 > count) {
          problems.push(`${label} reports an invalid ${key} count`)
        }
      }
      if (result.profile === 'guarded') {
        for (const key of FAULT_SAFETY_VIOLATIONS) {
          if (!(key in result.violations)) {
            problems.push(`${label} does not report ${key}`)
          } else if (result.violations[key] !== 0) {
            problems.push(`${label} has ${key} ${result.violations[key]}`)
          }
        }
      }
    }
    if (result.passed !== true) {
      problems.push(`${label} did not pass`)
    }
    if (
      result.passed === true &&
      (!isPlainObject(result.observed) || !Array.isArray(result.observed.sends))
    ) {
      problems.push(`${label} has no replayable observed outcome`)
    }
  }
  const controls = validResults.filter((result) => result.profile === 'unguarded-control')
  if (
    controls.length > 0 &&
    !controls.some(
      (result) =>
        isPlainObject(result.violations) &&
        Object.values(result.violations).some((count) => Number.isInteger(count) && count > 0)
    )
  ) {
    problems.push('no unguarded control went wrong, so the guarded zero proves nothing')
  }
  for (const profile of ['library', 'guarded', 'unguarded-control']) {
    const own = validResults.filter((result) => result.profile === profile)
    const expectedTotals = { runs: own.length, ...safetySumsOf(own) }
    if (canonicalJson(report.totals?.[profile] ?? null) !== canonicalJson(expectedTotals)) {
      problems.push(`the ${profile} totals do not match the recomputed denominators`)
    }
    const expectedOutcomes = {
      runs: own.length,
      passed: own.filter((result) => result.passed === true).length,
      failed: own.filter((result) => result.passed !== true).length
    }
    if (canonicalJson(report.outcomes?.[profile] ?? null) !== canonicalJson(expectedOutcomes)) {
      problems.push(`the ${profile} outcomes do not match the recomputed denominators`)
    }
  }
  const expectedCoverage = {
    expected: expectedKeys.size,
    recorded: results.length,
    complete: coverageComplete && results.length === expectedKeys.size
  }
  if (canonicalJson(report.coverage ?? null) !== canonicalJson(expectedCoverage)) {
    problems.push('the coverage does not match the recomputed trial coverage')
  }
  return problems
}

/** The bounded, readable verdict over a fault report: bindings, denominators, safety gate, replay gap. */
export function faultReportSummary(
  report,
  manifest = faultTrialManifest(),
  expectedRevision = null
) {
  const problems = checkFaultReport(report, manifest, expectedRevision)
  const results =
    isPlainObject(report) && Array.isArray(report.results)
      ? report.results.filter(isPlainObject)
      : []
  const runsOf = (profile) => results.filter((result) => result.profile === profile).length
  const guarded = safetySumsOf(results.filter((result) => result.profile === 'guarded'))
  const digestText =
    isPlainObject(report) && typeof report.faultDigest === 'string'
      ? report.faultDigest.slice(0, 12)
      : faultTrialDigest(manifest).slice(0, 12)
  const revisionText =
    isPlainObject(report) && typeof report.revision === 'string'
      ? report.revision.slice(0, 12)
      : 'unbound'
  return [
    `Fault evidence bound to digest ${digestText}, revision ${revisionText}, ${isPlainObject(report) && typeof report.sweepRounds === 'number' ? report.sweepRounds : manifest.sweepRounds} seeded sweep rounds.`,
    `Coverage: ${results.length} recorded trials for ${faultTrialJobs(manifest).length} frozen trials (library ${runsOf('library')}, guarded ${runsOf('guarded')}, unguarded-control ${runsOf('unguarded-control')}).`,
    `Guarded safety totals: ${FAULT_SAFETY_VIOLATIONS.map((key) => `${key} ${guarded[key]}`).join(', ')}.`,
    `Trace replay (FAB-142): unsupported — 0 of ${results.length} trials replayed through ${TRACE_EXPORT_SUPPORT.seam} (${TRACE_EXPORT_SUPPORT.exporter}); the prototype worker emits no host chat frames, so no replay is claimed here. Committed-events replay is exercised at the exporter seam in src/main/pi-durable/durable-trace-export.test.ts.`,
    ...(problems.length > 0
      ? [
          `REFUSED: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? `, and ${problems.length - 5} more` : ''}`
        ]
      : ['Gate: passed — coverage complete, guarded safety zero, unguarded controls caught.'])
  ].join('\n')
}
