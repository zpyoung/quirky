import { FAULTS } from './injected-faults.mjs'
import { mebibytes, milliseconds, table } from './trial-report.mjs'
import { FAILURE_CLASSES } from './workload-problems.mjs'

const share = (value) => (value === null ? '-' : `${(value * 100).toFixed(1)}%`)
const spread = ({ p50, p95, largest }) => `${p50} / ${p95} / ${largest}`
const named = (object) => Object.entries(object)

const DISTRIBUTION_ROWS = [
  ['Events held', ({ events }) => String(events)],
  ['MiB of events', ({ bytes }) => mebibytes(bytes)],
  ['Sessions', ({ sessions }) => String(sessions)],
  ['Events in a session, p50 / p95 / largest', (d) => spread(d.eventsPerSession)],
  ['Share of the largest session', (d) => share(d.largestSessionShare)],
  ['Events in an attempt, p50 / p95 / largest', (d) => spread(d.eventsPerAttempt)],
  ['Events in a delivery, p50 / p95 / largest', (d) => spread(d.eventsPerDelivery)],
  ['Bytes of an event, p50 / p95 / largest', (d) => spread(d.eventBytes)],
  ['Calls that failed', (d) => share(d.failedCalls)],
  ['Calls linked to an earlier one as its retry', (d) => share(d.linkedRetries)],
  ['Calls that carry a fingerprint of their arguments', (d) => share(d.callsWithArguments)],
  [
    'Events that carry fingerprints of what stood in the context',
    (d) => share(d.eventsWithContext)
  ],
  ['Values given as unknown', (d) => share(d.unknownValues)],
  ['Events with incomplete coverage', (d) => share(d.incompleteCoverage)],
  [
    'Kinds of event',
    ({ shareOfType }) =>
      named(shareOfType)
        .map(([type, value]) => `${type} ${share(value)}`)
        .join(', ')
  ]
]

const SHARED_ROWS = [
  ['Open an empty store ms', ({ shared }) => milliseconds(shared.openMs)],
  ['Import, events a second', ({ importedPerSecond }) => String(importedPerSecond)],
  ['Maintenance after the import ms', ({ shared }) => milliseconds(shared.maintenanceMs)],
  [
    'Close, reopen and answer ms',
    ({ closeMs, shared }) => `${milliseconds(closeMs)}, ${milliseconds(shared.reopenMs)}`
  ],
  ['Retention limit ms', ({ shared }) => milliseconds(shared.retentionMs)],
  ['Memory of the store MiB', ({ shared }) => shared.storeRssMiB.toFixed(0)],
  ["Memory of the trial's own process MiB", ({ trialRssMiB }) => trialRssMiB.toFixed(0)],
  [
    'Disk MiB, ratio to the corpus',
    ({ diskBytes, shared }) => `${mebibytes(diskBytes)}, ${shared.diskToCorpusRatio.toFixed(2)}`
  ],
  [
    'CPU seconds: import / live writes / reads',
    ({ cpuSeconds: cpu }) =>
      [cpu.import, cpu.liveWrites, cpu.search + cpu.reconstruction + cpu.diff + cpu.costs]
        .map((value) => value.toFixed(2))
        .join(' / ')
  ],
  [
    'CPU seconds: maintenance / retention / erase',
    ({ cpuSeconds: cpu }) =>
      [cpu.maintenance, cpu.retention, cpu.erase].map((value) => value.toFixed(2)).join(' / ')
  ]
]

const MEMORY_ROWS = {
  import: 'Import',
  maintenance: 'Maintenance after the import',
  liveWrites: 'Writes during a running chat',
  reconstruction: 'Session reconstruction',
  search: 'Searches',
  diff: 'Trajectory diffs',
  costs: 'Cost rollups',
  declaredUnsupported: 'Questions that were declared unsupported',
  retention: 'Retention limit',
  erase: 'Scoped erasure',
  other: "Opening, closing and the trial's own checks of the whole history"
}

function setSections({ rules, corpora, summary }) {
  return Object.keys(rules.sets).flatMap((set) => {
    const arms = Object.keys(summary[set])
    return [
      `### ${set}`,
      `${rules.sets[set]} ${corpora[set].held} events in ${corpora[set].projects} projects, the last ${corpora[set].liveDeliveries} deliveries written live.`,
      table(
        ['p50 / p95 ms, all samples', ...arms],
        named(rules.workloads).map(([workload, { title }]) => [
          title,
          ...arms.map((arm) => {
            const { p50, p95 } = summary[set][arm].workloads[workload]
            return `${milliseconds(p50)} / ${milliseconds(p95)}`
          })
        ])
      ),
      table(
        ['Median over rounds', ...arms],
        SHARED_ROWS.map(([label, read]) => [label, ...arms.map((arm) => read(summary[set][arm]))])
      ),
      table(
        ['Largest memory of the store MiB, median over rounds', ...arms],
        named(MEMORY_ROWS).map(([part, label]) => [
          label,
          ...arms.map((arm) => summary[set][arm].memoryMiB[part]?.toFixed(0) ?? '-')
        ])
      )
    ]
  })
}

const fileList = (files) => files.map((file) => `\`${file}\``).join(', ') || 'none'

const PRODUCT_STAGES = {
  afterQuirkyConfirmedTheErase: 'After Quirky confirmed the erase',
  afterARestart: 'After a restart of TrajectDB',
  afterAnAdministratorReclaims:
    "After OPTIMIZE and VACUUM with an administrator key, which Quirky's own isn't",
  afterDeletingTheDataFolder: 'After deleting its data folder'
}

const OBSERVE_ROWS = [
  [
    'Turn p50 / p95 ms',
    ({ turnP50Ms, turnP95Ms }) => `${milliseconds(turnP50Ms)} / ${milliseconds(turnP95Ms)}`
  ],
  ['Added to a turn ms, median over rounds', ({ addedMs }) => milliseconds(addedMs)],
  ['Within the budget', ({ overBudget }) => (overBudget ? '**no**' : 'yes')],
  ['Lost, refused or unsent events', ({ lost }) => String(lost)]
]
const RUN_ROWS = [
  ['CPU seconds of the host', 'hostCpuSeconds'],
  ['Disk of Observe, KiB', 'observeBytes'],
  ['Start TrajectDB ms', 'startupMs'],
  ['Wait for the last export ms', 'deliveryLagMs'],
  ['CPU seconds of TrajectDB', 'storeCpuSeconds'],
  ['Peak memory of TrajectDB MiB', 'storePeakRssMiB'],
  ['Disk of TrajectDB, KiB', 'storeBytes'],
  ['Erase until confirmed ms', 'eraseMs'],
  ['Teardown ms', 'teardownMs']
]

function medianCell(runs, arm, field) {
  const values = runs
    .flatMap((run) => (run.arm === arm && run[field] !== undefined ? [run[field]] : []))
    .toSorted((left, right) => left - right)
  if (values.length === 0) {
    return '-'
  }
  const middle = values[Math.floor(values.length / 2)]
  return field.endsWith('Bytes') ? (middle / 1024).toFixed(0) : milliseconds(middle)
}

function observeSections(observe, rules) {
  if (!observe) {
    return ['## Tracing disabled, local-only and exporting', 'Not measured in this run.']
  }
  const { arms } = rules.observe
  const examined = observe.runs.filter((run) => run.erasedBytes)
  const { answered, unsupported } = observe.exportedSpans
  return [
    '## Tracing disabled, local-only and exporting',
    `The same chat of ${observe.chat.turns} turns in Pi-Bolt ${observe.piBoltVersion}, against a stand-in model, over ${observe.rules.rounds} rounds. ${rules.observe.rule}`,
    table(
      ['Measure', ...arms],
      [
        ...OBSERVE_ROWS.map(([label, read]) => [
          label,
          ...arms.map((arm) => read(observe.arms[arm]))
        ]),
        ...RUN_ROWS.map(([label, field]) => [
          label,
          ...arms.map((arm) => medianCell(observe.runs, arm, field))
        ])
      ]
    ),
    '### Files that still hold an identifier of the erased trace',
    table(
      ['Stage', ...examined.map(({ arm }) => arm)],
      named(PRODUCT_STAGES).map(([stage, label]) => [
        label,
        ...examined.map(({ erasedBytes }) =>
          erasedBytes[stage] ? fileList(erasedBytes[stage]) : '-'
        )
      ])
    ),
    '### The same questions, asked of the spans that Quirky exported',
    table(
      ['Workload', 'Question', 'Records', 'Agrees with the reference'],
      answered.map(({ workload, name, size, agrees }) => [
        workload,
        name,
        String(size),
        agrees ? 'yes' : '**no**'
      ])
    ),
    ...[...named(unsupported.workloads), ...named(unsupported.questions)].map(
      ([name, why]) => `Declared unsupported, ${name}: ${why}`
    )
  ]
}

const STAGES = {
  beforeTheErase: 'Before the erase',
  afterTheDelete: 'After the delete alone',
  afterTheDocumentedReclaim: 'After the documented reclaim',
  afterClosing: 'After closing the store',
  afterARestartAndAnotherReclaim: 'After a restart and another reclaim'
}

export function renderWorkloadReport(results) {
  const { rules, environment, corpora, decision, reversals, erasedBytes, faults, failures } =
    results
  const names = rules.candidates
  const loads = results.trials.map(({ loadBefore }) => loadBefore).toSorted((a, b) => a - b)
  const sets = Object.keys(rules.sets)
  const sections = [
    '# Trace workload comparison report',
    'Written by `workload-report.mjs` from `workload-results.json.gz`. Do not edit it.',
    ...(results.decisive
      ? []
      : ['**A dry run or a shortened one. Its verdicts are no evidence.**']),
    failures.length === 0
      ? 'The comparison holds: no wrong match, lost event, leak or undeclared unsupported question, and every round finished.'
      : `**The comparison failed.**\n\n${failures.map((text) => `- ${text}`).join('\n')}`,
    '## Verdicts',
    table(
      ['Workload', ...names],
      named(rules.workloads).map(([workload, { title }]) => [
        title,
        ...names.map((name) => {
          const { verdict, conclusive } = decision[workload][name]
          return conclusive ? verdict : `${verdict} (inconclusive)`
        })
      ])
    ),
    named(rules.verdicts)
      .map(([verdict, meaning]) => `- ${verdict}: ${meaning}`)
      .join('\n'),
    '### Why',
    named(decision)
      .flatMap(([workload, judged]) =>
        named(judged).flatMap(([name, { reasons, comparison }]) =>
          reasons.length === 0
            ? []
            : [
                `- ${rules.workloads[workload].title}, ${name}: ${reasons.join('; ')}${
                  comparison
                    ? ` (${comparison.medianSpeedup} times as fast, ${comparison.savingMs} ms saved)`
                    : ''
                }`
              ]
        )
      )
      .join('\n'),
    ...named(rules.declaredUnsupported).flatMap(([name, questions]) =>
      named(questions).map(
        ([question, why]) => `Declared unsupported, ${name}, ${question}: ${why}`
      )
    ),
    '### Without the declared questions',
    'What the verdict of a store would be if nobody asked it a question that it declared unsupported. It decides nothing.',
    named(results.decisionWithoutDeclared)
      .flatMap(([workload, judged]) =>
        Object.keys(rules.declaredUnsupported).map((name) => {
          const { verdict, reasons } = judged[name]
          return `- ${rules.workloads[workload].title}, ${name}: ${verdict}, ${reasons.join('; ')}`
        })
      )
      .join('\n'),
    '## Synthetic and observed distributions',
    table(
      ['Measure', ...sets],
      DISTRIBUTION_ROWS.map(([label, read]) => [
        label,
        ...sets.map((set) => read(corpora[set].distribution))
      ])
    ),
    '### Order of the stores',
    'The median over rounds of each p95, in ms, from fast to slow.',
    table(
      ['Workload', ...sets],
      named(results.rankings).map(([workload, ranked]) => [
        rules.workloads[workload].title,
        ...sets.map((set) =>
          ranked[set].map(({ arm, p95 }) => `${arm} ${milliseconds(p95)}`).join(', ')
        )
      ])
    ),
    '### Stores that change places between two corpora',
    reversals.length === 0
      ? 'None beyond the noise. A pair within it can still stand in another order above.'
      : reversals
          .map(
            ({ workload, from, to, fasterBefore, fasterAfter }) =>
              `- ${rules.workloads[workload].title}: ${fasterBefore} is faster on ${from}, ${fasterAfter} on ${to}`
          )
          .join('\n'),
    '## Measurements',
    ...setSections(results),
    '## Erased bytes',
    `Files that hold an erased identifier as plain text, out of ${erasedBytes[names[0]].textsLookedFor} looked for. A compressed copy isn't found.`,
    table(
      ['Stage', ...names],
      named(STAGES).map(([stage, label]) => [
        label,
        ...names.map((name) => fileList(erasedBytes[name].stages?.[stage].files ?? ['not checked']))
      ])
    ),
    ...observeSections(results.observe, rules),
    '## Injected faults',
    table(
      ['Fault put into the fallback', 'What must be reported', 'Failed the comparison'],
      named(FAULTS).map(([name, { reports }]) => {
        const found = faults[name].problems?.[reports]
        return [
          name,
          `${reports}: ${FAILURE_CLASSES[reports]}`,
          found
            ? `yes, ${found.count} times, first ${found.examples[0].workload} ${found.examples[0].name}`
            : '**no**'
        ]
      })
    ),
    '## Conditions',
    [
      `- Commit ${environment.commit}${environment.uncommittedTrialFiles ? ' with uncommitted trial files' : ''}, rules ${environment.rulesSha256.slice(0, 16)}, ${results.part} part`,
      `- Node ${environment.node}, ${environment.processor}, ${environment.processors} processors, Linux ${environment.kernel}, ${environment.runner}`,
      `- ${rules.limits.cpus} processors and ${rules.limits.treeRssMiB} MiB for each trial, ${rules.limits.engineMemoryMiB} MiB for a store's cache, ${rules.schedule.rounds} rounds, ${results.seconds} s in all`,
      `- Load average before a trial: ${loads[0].toFixed(2)} at least, ${loads[Math.floor(loads.length / 2)].toFixed(2)} median, ${loads.at(-1).toFixed(2)} at most`,
      `- Cache: a new process and an empty data folder for each trial, ${rules.schedule.warmupPasses} unmeasured pass, then ${rules.schedule.measuredPasses} measured ones on a warm page cache. Result caches are off.`,
      `- Real model traces: ${rules.evidence.liveModelTraces ? 'yes' : `none. ${rules.evidence.why}`}`,
      `- Teardown: ${results.teardown.processes} trial processes and ${results.teardown.ports} service ports, ${results.teardown.leftovers} left behind`
    ].join('\n')
  ]
  return `${sections.join('\n\n')}\n`
}
