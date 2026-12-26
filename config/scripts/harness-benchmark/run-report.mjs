import { summarizeBenchmarkSamples } from '../benchmark-sample-summary.mjs'
import { isScored } from './run-records-v1.ts'

const REPORT_VERSION = 1
const SYNTHETIC_NOTICE =
  'Synthetic arms exercise this pipeline with scripted replies. They say nothing about agent quality.'

const countBy = (values) =>
  Object.fromEntries(
    [...new Set(values)]
      .toSorted()
      .map((value) => [value, values.filter((other) => other === value).length])
  )

const share = (numerator, denominator) => ({
  numerator,
  denominator,
  rate: denominator === 0 ? null : Number((numerator / denominator).toFixed(4))
})

const isVerified = ({ final }) => final?.verified === true
const hasWholeCost = ({ cost }) => cost.quality === 'reported' || cost.quality === 'estimated'
const sum = (numbers) => numbers.reduce((total, number) => total + number, 0)

function costPerSuccess(scored) {
  const successes = scored.filter(isVerified).length
  const knownMicros = sum(scored.map(({ cost }) => Number(cost.micros ?? 0)))
  const isCostKnown = scored.some(({ cost }) => cost.micros !== null)
  const hasCost = isCostKnown && successes > 0
  return {
    knownMicros: isCostKnown ? knownMicros : null,
    successes,
    micros: hasCost ? Math.round(knownMicros / successes) : null,
    missing: hasCost ? null : successes === 0 ? 'no-verified-attempt' : 'no-cost-reported',
    // Attempts without a whole cost make the figure a lower bound
    attemptsWithoutWholeCost: scored.filter((record) => !hasWholeCost(record)).length,
    hasEstimates: scored.some(({ cost }) => cost.quality === 'estimated')
  }
}

function outcomes(records) {
  const scored = records.filter(isScored)
  const judged = scored.filter(({ final }) => final !== null)
  // Attempts that ended by themselves, because a time limit is not a measurement of the work
  const elapsed = judged.map(({ observation }) => observation.elapsedMs)
  return {
    planned: records.length,
    scored: scored.length,
    statuses: countBy(records.map(({ status }) => status)),
    reasons: countBy(records.flatMap(({ reason }) => (reason ? [reason] : []))),
    firstPassSuccess: share(
      scored.filter(({ firstPass }) => firstPass?.verified === true).length,
      scored.length
    ),
    verifiedCompletion: share(scored.filter(isVerified).length, scored.length),
    regressions: share(
      judged.filter(({ final }) => final.regressionPassed < final.regressionExpected).length,
      judged.length
    ),
    interventions: {
      followUps: sum(scored.map(({ interventions }) => interventions.followUps)),
      humanRequests: sum(scored.map(({ interventions }) => interventions.humanRequests)),
      attemptsWithAny: scored.filter(
        ({ interventions }) => interventions.followUps + interventions.humanRequests > 0
      ).length
    },
    elapsed: elapsed.length > 0 ? summarizeBenchmarkSamples(elapsed) : null,
    costPerSuccess: costPerSuccess(scored)
  }
}

const modelId = (name) => name?.split('/').at(-1) ?? null
/** Providers add the date of a release to a model's name. Any other addition is another model. */
const RELEASE_DATE = /^-(?:\d{8}|\d{4}-\d{2}-\d{2})$/
/** A context size in brackets asks the same model for more room. */
const withoutContextSize = (name) => name.replace(/\[\w+\]$/, '')
const isSameModel = (chosen, served) =>
  served === chosen || (served.startsWith(chosen) && RELEASE_DATE.test(served.slice(chosen.length)))

/** Whether a difference between two arms can be put down to their harness. */
function cohortOf(left, right, recordsOf) {
  const [first, second] = [left, right].map(({ configuration }) => configuration)
  if (left.armId === right.armId || left.configurationDigest === right.configurationDigest) {
    return { cohort: 'not-comparable', why: 'same-configuration' }
  }
  if (first.evidence !== second.evidence) {
    return { cohort: 'not-comparable', why: 'different-evidence' }
  }
  if ([left, right].some(({ armId }) => !recordsOf(armId).some(isScored))) {
    return { cohort: 'not-comparable', why: 'no-scored-attempts' }
  }
  if (modelId(first.model) !== modelId(second.model)) {
    return { cohort: 'mixed-model', why: 'different-model' }
  }
  if (first.effort !== second.effort) {
    return { cohort: 'mixed-model', why: 'different-effort' }
  }
  const chosen = withoutContextSize(modelId(first.model) ?? '')
  const served = [left, right].map(({ armId }) =>
    recordsOf(armId).flatMap(({ modelsServed }) =>
      modelsServed.map((name) => withoutContextSize(modelId(name)))
    )
  )
  if (served.flat().some((name) => !isSameModel(chosen, name))) {
    return { cohort: 'mixed-model', why: 'another-model-answered' }
  }
  if (new Set(served.flat().filter((name) => name !== chosen)).size > 1) {
    return { cohort: 'mixed-model', why: 'different-releases-answered' }
  }
  return {
    cohort: 'model-matched',
    why: served.every((names) => names.length > 0) ? 'confirmed' : 'model-not-reported'
  }
}

function compare(control, comparator, recordsOf) {
  const attemptKey = ({ taskId, repetition }) => `${taskId}#${repetition}`
  const others = new Map(
    recordsOf(comparator.armId)
      .filter(isScored)
      .map((record) => [attemptKey(record), record])
  )
  const pairs = recordsOf(control.armId)
    .filter(isScored)
    .flatMap((record) => {
      const other = others.get(attemptKey(record))
      return other ? [[isVerified(record), isVerified(other)]] : []
    })
  const count = (left, right) =>
    pairs.filter(([first, second]) => first === left && second === right).length
  const { cohort, why } = cohortOf(control, comparator, recordsOf)
  return {
    control: control.armId,
    comparator: comparator.armId,
    cohort,
    why,
    // Only attempts that both arms were scored on. The arms' own rates keep every one.
    pairs:
      cohort === 'not-comparable'
        ? null
        : {
            both: count(true, true),
            controlOnly: count(true, false),
            comparatorOnly: count(false, true),
            neither: count(false, false),
            total: pairs.length
          }
  }
}

/**
 * Builds the report from an export alone, so that a replay needs no harness. It leaves out an arm
 * with a withheld attempt, because its rates would have another denominator than the run's.
 */
export function buildReport({ corpus, run, arms: exportedArms, records, withheld }) {
  const partialArmIds = new Set(withheld?.records.map(({ armId }) => armId))
  const arms = exportedArms.filter(({ armId }) => !partialArmIds.has(armId))
  const recordsOf = (armId) => records.filter((record) => record.armId === armId)
  const ofRole = (role) => arms.filter((arm) => arm.role === role)
  return {
    reportVersion: REPORT_VERSION,
    runId: run.runId,
    corpusDigest: corpus.corpusDigest,
    repetitions: run.repetitions,
    arms: arms.map(({ armId, role, configurationDigest, configuration }) => ({
      armId,
      role,
      evidence: configuration.evidence,
      harness: configuration.harness,
      harnessVersion: configuration.harnessVersion,
      model: configuration.model,
      effort: configuration.effort,
      configurationDigest,
      ...outcomes(recordsOf(armId)),
      tasks: corpus.tasks.map(({ taskId, kind }) => {
        const taskRecords = recordsOf(armId).filter((record) => record.taskId === taskId)
        const scored = taskRecords.filter(isScored)
        return {
          taskId,
          kind,
          statuses: countBy(taskRecords.map(({ status }) => status)),
          verifiedCompletion: share(scored.filter(isVerified).length, scored.length)
        }
      })
    })),
    comparisons: ofRole('control').flatMap((control) =>
      ofRole('comparator').map((comparator) => compare(control, comparator, recordsOf))
    )
  }
}

const shareText = ({ numerator, denominator, rate }) =>
  rate === null ? `none of 0` : `${numerator} of ${denominator} (${(rate * 100).toFixed(0)}%)`

function costText({ micros, missing, attemptsWithoutWholeCost, hasEstimates }) {
  if (micros === null) {
    return missing
  }
  const dollars = `$${(micros / 1_000_000).toFixed(4)}`
  const notes = [
    ...(hasEstimates ? ['estimated'] : []),
    ...(attemptsWithoutWholeCost > 0
      ? [`at least, ${attemptsWithoutWholeCost} without a whole cost`]
      : [])
  ]
  return notes.length > 0 ? `${dollars} (${notes.join('; ')})` : dollars
}

const countsText = (counts) =>
  Object.entries(counts)
    .map(([name, count]) => `${name} ${count}`)
    .join(', ')

const row = (cells) => `| ${cells.join(' | ')} |`
const table = (head, rows) => [row(head), row(head.map(() => '---')), ...rows.map(row)]

function armRow(arm) {
  const { followUps, humanRequests, attemptsWithAny } = arm.interventions
  return [
    `${arm.armId} (${arm.role}, ${arm.evidence})`,
    arm.model ? `${arm.model} at ${arm.effort}` : 'none',
    `${arm.scored} of ${arm.planned}`,
    shareText(arm.firstPassSuccess),
    shareText(arm.verifiedCompletion),
    shareText(arm.regressions),
    `${followUps} follow-ups, ${humanRequests} requests in ${attemptsWithAny} attempts`,
    arm.elapsed ? `${(arm.elapsed.medianMs / 1000).toFixed(2)} s` : 'none',
    costText(arm.costPerSuccess)
  ]
}

function comparisonRow({ control, comparator, cohort, why, pairs }) {
  return [
    `${comparator} against ${control}`,
    `${cohort} (${why})`,
    ...(pairs
      ? [pairs.both, pairs.controlOnly, pairs.comparatorOnly, pairs.neither, pairs.total]
      : ['-', '-', '-', '-', '-'])
  ]
}

export function formatReport(report) {
  const hasSynthetic = report.arms.some(({ evidence }) => evidence === 'synthetic')
  return [
    `# Harness benchmark ${report.runId}`,
    '',
    ...(hasSynthetic ? [SYNTHETIC_NOTICE, ''] : []),
    ...table(
      [
        'Arm',
        'Model',
        'Scored',
        'First pass',
        'Verified',
        'Regressions',
        'Interventions',
        'Median time',
        'Cost per success'
      ],
      report.arms.map(armRow)
    ),
    '',
    ...table(
      ['Arm', 'Attempts', 'Reasons'],
      report.arms.map((arm) => [arm.armId, countsText(arm.statuses), countsText(arm.reasons)])
    ),
    '',
    ...(report.arms.length > 0
      ? [
          ...table(
            ['Task', ...report.arms.map(({ armId }) => armId)],
            report.arms[0].tasks.map(({ taskId }, index) => [
              taskId,
              ...report.arms.map(({ tasks }) => shareText(tasks[index].verifiedCompletion))
            ])
          ),
          ''
        ]
      : ['No arm has a complete copy to report.', '']),
    ...(report.comparisons.length > 0
      ? table(
          ['Comparison', 'Cohort', 'Both', 'Control only', 'Comparator only', 'Neither', 'Pairs'],
          report.comparisons.map(comparisonRow)
        )
      : []),
    ''
  ].join('\n')
}
