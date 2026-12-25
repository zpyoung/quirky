import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const table = (header, rows) =>
  [header, header.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n')
export const mebibytes = (bytes) => (bytes === undefined ? '-' : (bytes / 1024 / 1024).toFixed(1))
export const milliseconds = (value) => (value >= 100 ? value.toFixed(0) : value.toFixed(2))

function gateRows(rules, conformance) {
  return Object.keys(rules.gates).map((gate) => [
    gate,
    ...rules.simplestFirst.map((name) => {
      const result = conformance[name].gates?.[gate]
      return result ? (result.passed ? 'pass' : '**fail**') : '-'
    })
  ])
}

const MEASURES = [
  ['Pattern query p50 / p95 / p99 ms', ({ latencyMs: { match } }) => percentiles(match)],
  ['History page p50 / p95 / p99 ms', ({ latencyMs: { historyPage } }) => percentiles(historyPage)],
  ['Accept a batch of 256, p50 / p95 / p99 ms', ({ latencyMs: { accept } }) => percentiles(accept)],
  ['Open an empty store ms', ({ prepareMs }) => milliseconds(prepareMs)],
  ['Reopen and answer ms', ({ medians }) => milliseconds(medians.reopenMs)],
  ['Erase one scope and reclaim ms', ({ medians }) => milliseconds(medians.eraseScopeMs)],
  [
    'CPU seconds, accept / pattern queries',
    (arm) => `${arm.acceptCpuSeconds} / ${arm.matchCpuSeconds}`
  ],
  ['Peak memory of the process tree MiB', ({ medians }) => medians.peakTreeRssMiB.toFixed(0)],
  [
    'Disk MiB, and ratio to the corpus',
    ({ diskBytes, medians }) => `${mebibytes(diskBytes)}, ${medians.diskToCorpusRatio.toFixed(2)}`
  ],
  ['Dropped events', ({ droppedEvents }) => String(droppedEvents)]
]
const percentiles = ({ p50, p95, p99 }) => [p50, p95, p99].map(milliseconds).join(' / ')

function statusText({ status, failedGates = [], overBudget = [], reason }) {
  const details = [...failedGates, ...overBudget, reason].filter(Boolean).join(', ')
  return details ? `${status} (${details})` : status
}

export function renderTrialReport(
  { environment, product, corpus, conformance, teardown, decision, withoutErasedTextGate, seconds },
  rules
) {
  const names = rules.simplestFirst
  const measured = names.filter((name) => decision.candidates[name].summary)
  const probes = names.flatMap((name) => conformance[name].operations?.trajectoryOperator ?? [])
  const sections = [
    '# Trace storage trial report',
    'Written by `trial-report.mjs` from `trial-results.json`. Do not edit it.',
    `Outcome: **${decision.outcome}**, adapter: **${decision.adapter ?? 'none'}**. ${decision.reason}`,
    table(
      ['Candidate', 'Version', 'Result'],
      names.map((name) => [
        name,
        conformance[name].version ?? conformance[name].engineVersion ?? '-',
        statusText(decision.candidates[name])
      ])
    ),
    '## Gates',
    table(['Gate', ...names], gateRows(rules, conformance)),
    ...names.flatMap((name) =>
      Object.entries(conformance[name].gates ?? {})
        .filter(([, { passed }]) => !passed)
        .map(([gate, { problems }]) => `${name}, ${gate}: \`${JSON.stringify(problems)}\``)
    ),
    `Events acknowledged before the kill, and lost: ${names
      .filter((name) => conformance[name].afterKill)
      .map(
        (name) =>
          `${name} ${conformance[name].afterKill.expected}, ${conformance[name].afterKill.lost}`
      )
      .join('; ')}.`,
    '## Measurements',
    table(
      ['Measure', ...measured],
      [
        ...MEASURES.map(([label, read]) => [
          label,
          ...measured.map((name) => read(decision.candidates[name].summary))
        ]),
        [
          'Download MiB, installed MiB',
          ...measured.map((name) =>
            conformance[name].downloadBytes
              ? `${mebibytes(conformance[name].downloadBytes)}, ${mebibytes(conformance[name].installedBytes)}`
              : '0, 0'
          )
        ]
      ]
    ),
    'Percentiles pool every measured sample. The other rows are medians over rounds.',
    decision.noise
      ? `Noise: two identical SQLite arms differ by a factor of ${decision.noise.medianRatio} at the median and ${decision.noise.largestRatio} at most, over ${decision.noise.rounds} rounds.`
      : 'Noise: the control arm did not run.',
    '## Comparisons',
    `By the rules: ${describeComparisons(decision.comparisons)}`,
    `If the erasedText gate did not count, for information only: ${names
      .map((name) => `${name} ${statusText(withoutErasedTextGate.candidates[name])}`)
      .join('; ')}. ${describeComparisons(withoutErasedTextGate.comparisons)}`,
    '## Operations a candidate does not implement',
    table(
      ['Operation', ...names],
      ['engineGrants', 'trajectoryOperator'].map((operation) => [
        operation,
        ...names.map((name) => operationText(conformance[name], operation))
      ])
    ),
    ...(probes.length > 0
      ? [
          '### Answers of the built-in trajectory operator and span table',
          'The questions were picked to find wrong answers, so the share says nothing about typical use.',
          table(
            ['Question', 'Expected', 'Answered', 'Agrees'],
            probes.map(({ name, expected, actual, agrees, inexpressible }) => [
              name,
              expected.join(', ') || 'none',
              actual.join(', ') || 'none',
              inexpressible ? 'cannot be asked' : agrees ? 'yes' : '**no**'
            ])
          )
        ]
      : []),
    '## Conditions',
    [
      `- Commit ${environment.commit}${environment.uncommittedTrialFiles ? ' with uncommitted trial files' : ''}, rules ${environment.rulesSha256.slice(0, 16)}, corpus ${corpus.sha256.slice(0, 16)}`,
      `- ${corpus.deliveries} deliveries, ${corpus.events} events, ${mebibytes(corpus.bytes)} MiB, ${corpus.scopes} scopes, ${corpus.missingRanges} lost ranges`,
      `- Node ${environment.node}, ${environment.processor}, ${environment.processors} processors, Linux ${environment.kernel}, ${environment.runner}`,
      `- ${rules.limits.cpus} processors and ${rules.limits.treeRssMiB} MiB for each trial, ${rules.schedule.rounds} rounds, ${seconds} s in all`,
      `- Product: not started. Files that could emit or read a trace: ${product.traceImporters.join(', ') || 'none'}`,
      `- Teardown: ${teardown.processes} trial processes and ${teardown.ports} service ports, ${teardown.leftovers} left behind. Temporary folder removed: ${teardown.temporaryFolderRemoved ? 'yes' : 'no'}`
    ].join('\n')
  ]
  return `${sections.join('\n\n')}\n`
}

function operationText({ unimplemented, operations }, operation) {
  if (unimplemented?.[operation]) {
    return 'not implemented'
  }
  const probed = operations?.[operation]
  if (Array.isArray(probed)) {
    const asked = probed.filter(({ inexpressible }) => !inexpressible)
    const wrong = asked.filter(({ agrees }) => !agrees).length
    return `wrong on ${wrong} of ${asked.length} questions below, and cannot ask ${probed.length - asked.length}`
  }
  return probed?.status ?? '-'
}

const describeComparisons = (comparisons) =>
  Object.entries(comparisons)
    .map(
      ([name, { against, medianSpeedup, smallestSpeedup, savingMs, replaces }]) =>
        `${against} takes ${medianSpeedup} times as long as ${name} at the median and ${smallestSpeedup} times in ${name}'s worst round, a difference of ${savingMs} ms. ${name} ${replaces ? 'replaces' : 'does not replace'} it.`
    )
    .join(' ') || 'nothing to compare.'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rules = JSON.parse(readFileSync(new URL('./decision-rules.json', import.meta.url), 'utf8'))
  const file = process.argv[2] ?? join(import.meta.dirname, 'results/trial-results.json')
  process.stdout.write(renderTrialReport(JSON.parse(readFileSync(file, 'utf8')), rules))
}
