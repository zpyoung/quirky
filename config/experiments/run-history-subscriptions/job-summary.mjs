const KIB = 1024

const FORMATS = {
  Ms: (value) => `${value.toFixed(1)} ms`,
  Bytes: (value) => `${(value / KIB).toFixed(1)} KiB`,
  Shown: (value) => `${(value * 100).toFixed(1)}%`
}

function formatValue(metric, value) {
  const suffix = Object.keys(FORMATS).find((ending) => metric.endsWith(ending))
  return suffix ? FORMATS[suffix](value) : String(value)
}

const REPLAY_COLUMNS = {
  CPU: 'cpuMs',
  'Peak heap': 'peakHeapBytes',
  'Retained heap': 'retainedHeapBytes',
  'Desktop p50': 'desktopLatencyP50Ms',
  'Desktop p95': 'desktopLatencyP95Ms',
  'Phone p50': 'phoneLatencyP50Ms',
  'Phone p95': 'phoneLatencyP95Ms',
  'Slow reader p95': 'slowLatencyP95Ms',
  'All downlink': 'downlinkBytes',
  'Phone downlink': 'phoneDownlinkBytes',
  'Phone after first view': 'phoneLiveBytes',
  'Largest payload': 'largestPayloadBytes',
  Refreshes: 'refreshes',
  'Host reads': 'hostReads',
  Resume: 'resumeMs',
  'Expired cursor': 'expiredCursorMs',
  'Desktop revisions': 'desktopRevisionsShown'
}

const OUTPUT_COLUMNS = {
  CPU: 'cpuMs',
  'Peak heap': 'peakHeapBytes',
  'Retained heap': 'retainedHeapBytes',
  Snapshots: 'snapshots'
}

function table(headers, rows) {
  const line = (cells) => `| ${cells.join(' | ')} |`
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)].join('\n')
}

function measurementTable(aggregates, columns) {
  return table(
    ['Arm', ...Object.keys(columns)],
    aggregates.map(({ arm, metrics }) => [
      `\`${arm}\``,
      ...Object.values(columns).map((metric) => {
        const { median, max } = metrics[metric]
        const shown = formatValue(metric, median)
        return median === max ? shown : `${shown} (max ${formatValue(metric, max)})`
      })
    ])
  )
}

function checkSection(checks) {
  const failed = checks.filter((entry) => !entry.passed)
  return [
    '## Gates',
    `${checks.length - failed.length} of ${checks.length} passed.`,
    ...(failed.length > 0
      ? [
          table(
            ['Arm', 'Runs', 'Gate', 'Detail'],
            failed.map((entry) => [
              entry.arm,
              entry.runs ?? '',
              entry.name,
              entry.detail.replaceAll('|', '/')
            ])
          )
        ]
      : [])
  ]
}

/** The number a rule's ratio is judged against, so nobody has to work it out from rounded medians. */
function measuredShare({ reference, candidate }) {
  return reference.median > 0
    ? `${((candidate.median / reference.median) * 100).toFixed(1)}%`
    : 'none'
}

function decisionSection(decisions) {
  return decisions.flatMap((decision) => [
    `### ${decision.id}: ${decision.outcome}`,
    decision.question,
    table(
      ['Rule', 'Runs', 'Reference', 'Candidate', 'Share', 'Met'],
      decision.rules.flatMap((rule) =>
        rule.observed.map((entry) => [
          `${rule.kind} ${rule.metric} ${rule.addedBytes === undefined ? `≤ ${rule.ratio}×` : `≤ +${rule.addedBytes} bytes`}`,
          entry.runs ?? '',
          formatValue(rule.metric, entry.reference.median),
          formatValue(rule.metric, entry.candidate.median),
          measuredShare(entry),
          entry.met ? 'yes' : 'no'
        ])
      )
    )
  ])
}

function footprintSection({ arms, modules, sourceLines, packages }) {
  return [
    '## Size and compatibility',
    table(
      ['Arm bundle', 'Minified', 'Gzip'],
      Object.entries(arms).map(([arm, size]) => [
        `\`${arm}\``,
        formatValue('Bytes', size.minifiedBytes),
        formatValue('Bytes', size.gzipBytes)
      ])
    ),
    table(
      [
        'Chord module',
        'Gzip',
        'Node imports',
        'Runs without Node',
        'Needs',
        'Hermes',
        'Hermes, lowered to ES2020'
      ],
      Object.entries(modules).map(([name, probe]) => [
        name,
        formatValue('Bytes', probe.gzipBytes),
        probe.nodeImports.join(', ') || 'none',
        probe.failureWithoutNode ?? 'yes',
        probe.requires.join(', ') || 'nothing',
        probe.hermesAsShipped.compiled ? 'compiles' : 'refused',
        probe.hermesLowered.compiled ? 'compiles' : 'refused'
      ])
    ),
    table(
      ['Mechanism', 'Reference lines', 'Candidate lines'],
      Object.entries(sourceLines).map(([id, lines]) => [id, lines.reference, lines.candidate])
    ),
    table(
      ['Package', 'Version', 'Licence', 'Licence text shipped', 'Installed'],
      packages.map((entry) => [
        entry.name,
        entry.version,
        entry.license,
        entry.shipsLicenseText ? 'yes' : 'no',
        formatValue('Bytes', entry.installedBytes)
      ])
    )
  ]
}

export function renderSummary(results) {
  const { environment, checks, aggregates, decisions, footprint, unrepeated } = results
  const sections = [
    '# Run History subscription benchmark',
    `Source \`${environment.sourceSha}\`, Node ${environment.node}, ${environment.cpu}, ${environment.trials} trials per arm.`,
    ...checkSection(checks)
  ]
  if (!decisions) {
    const reason = results.failure
      ? `Stopped before a result:\n\n\`\`\`\n${results.failure}\n\`\`\``
      : 'Timing was skipped because a gate failed.'
    return `${[...sections, reason].join('\n\n')}\n`
  }
  const sizes = [...new Set(aggregates.map((entry) => entry.runs))]
  return `${[
    ...sections,
    unrepeated.length === 0
      ? 'Bytes, refreshes and reads were identical in every trial.'
      : `Not identical between trials: ${unrepeated.join(', ')}.`,
    '## Predeclared rules',
    ...decisionSection(decisions),
    ...sizes.flatMap((runs) => [
      runs === 0 ? '## Gate output stream' : `## ${runs} runs`,
      measurementTable(
        aggregates.filter((entry) => entry.runs === runs),
        runs === 0 ? OUTPUT_COLUMNS : REPLAY_COLUMNS
      )
    ]),
    ...footprintSection(footprint)
  ].join('\n\n')}\n`
}
