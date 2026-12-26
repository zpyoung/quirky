import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkFaultReport, faultReportSummary } from './fault-manifest.mjs'

/** The checkout this summary runs in, independently of what a report claims. */
function expectedRevisionOf() {
  if (/^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA ?? '')) {
    return process.env.GITHUB_SHA
  }
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    return null
  }
}

const directory = process.argv[2]
if (!directory) {
  throw new Error('Pass the folder the result files were written to')
}
const read = async (name) => {
  try {
    return JSON.parse(await readFile(join(directory, name), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}
const row = (cells) => `| ${cells.join(' | ')} |`
const table = (headings, rows) =>
  [row(headings), row(headings.map(() => '---')), ...rows.map(row)].join('\n')
const found = (violations) =>
  Object.entries(violations ?? {})
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `${name} ${count}`)
    .join(', ') || 'none'

function recoverySection(report, title) {
  const expectedRevision = expectedRevisionOf()
  const problems = checkFaultReport(report, undefined, expectedRevision)
  if (problems.length > 0) {
    throw new Error(
      `fault report refused (${title}): ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? `, and ${problems.length - 5} more` : ''}`
    )
  }
  const groups = new Map()
  for (const result of report.results) {
    const name = result.name.replace(/^kill-anywhere-\d+$/, 'kill-anywhere')
    const group = groups.get(name) ?? {
      ...result,
      name,
      library: [],
      guarded: [],
      'unguarded-control': []
    }
    group[result.profile].push(result)
    groups.set(name, group)
  }
  const cell = (results) => {
    if (results.length === 0) {
      return 'not run'
    }
    const errors = results.filter(({ error }) => error)
    if (errors.length > 0) {
      return `error: ${errors[0].error}`
    }
    const summed = {}
    for (const { violations } of results) {
      for (const [name, count] of Object.entries(violations)) {
        summed[name] = (summed[name] ?? 0) + count
      }
    }
    const runs = results.length > 1 ? ` in ${results.length} runs` : ''
    return `${found(summed)}${runs}`
  }
  const total = ({ runs, ...counts }) => [runs, ...Object.values(counts)]
  return [
    `## ${title}`,
    faultReportSummary(report, undefined, expectedRevision),
    `pi-durable ${report.library}, ${report.runtime}, ${report.platform}. ${report.interruption}`,
    `Result: ${report.passed ? 'every case behaved as recorded' : 'FAILED'}. Random rounds that went wrong without the guards: ${report.controlRoundsThatWentWrong}. Of ${report.randomKills.total} random kills with the guards, ${report.randomKills.whileReopening} hit a worker that was still reopening after an earlier kill, and a person pressed Stop in ${report.randomKills.roundsWithStop} rounds.`,
    table(
      ['Profile', 'Runs', ...Object.keys(report.totals.guarded).slice(1)],
      Object.entries(report.totals).map(([profile, totals]) => [profile, ...total(totals)])
    ),
    table(
      ['Case', 'Interrupts', 'Exit point', 'Library alone', 'With host guards'],
      [...groups.values()].map((group) => [
        group.name,
        group.interrupts,
        group.exitPoint,
        group['unguarded-control'].length > 0
          ? `random kills without the guards: ${cell(group['unguarded-control'])}`
          : cell(group.library),
        cell(group.guarded)
      ])
    )
  ]
}

function bridgeSection(report) {
  return [
    '## Quirky paths compared',
    table(
      [
        'Capability',
        'ACP as Quirky drives a plugin agent',
        'ACP with private requests',
        'Narrow adapter'
      ],
      Object.entries(report.capabilities).map(([name, cells]) => [name, ...Object.values(cells)])
    )
  ]
}

const checkTable = ({ results }) =>
  table(
    ['Case', 'Checks', 'Failed'],
    results.map(({ name, checks, failures, error }) => [
      name,
      checks.length,
      error ? 'stopped early' : failures.map(({ what }) => what).join(', ') || 'none'
    ])
  )

function ownershipSection(report) {
  return [
    '## Real hosts and their workers, killed, raced and replaced',
    `${report.runtime}, ${report.platform}. ${report.interruption} Result: ${report.passed ? 'every check held' : 'FAILED'}.`,
    checkTable(report),
    'Some of these depend on timing. In this run:',
    report.results
      .flatMap(({ name, notes }) => notes.map((note) => `- ${name}. ${note}.`))
      .join('\n')
  ]
}

function approvedModelSection(report) {
  return [
    '## Approved models, with stand-in providers',
    `${report.runtime}, ${report.platform}. Result: ${report.passed ? 'every check held' : 'FAILED'}. ${report.keysPlanted} planted keys and ${report.tokensMade} tokens were looked for in ${report.searched.files} files, every chat and log, and ${report.searched.workers} worker environments. Found in: ${report.secretsFoundIn.join(', ') || 'none of them'}.`,
    checkTable(report)
  ]
}

function measurementSection(report) {
  const timing = ({ samples, median, p95, max }) => [samples, median, p95, max]
  const megabytes = (bytes) => (bytes / 1e6).toFixed(1)
  const { runtime } = report
  const host = runtime.electron
    ? `Electron ${runtime.electron}, Node ${runtime.node}`
    : `Node ${runtime.node}`
  return [
    `## Measurements (${host}, ${runtime.platform}, ${runtime.cpuCount} CPUs)`,
    table(
      ['Measured', 'Samples', 'Median', 'p95', 'Max'],
      [
        ['Runtime alone, ms', ...timing(report.coldStartMs.bareNode)],
        ['Cold start from packages, ms', ...timing(report.coldStartMs.fromPackages)],
        ['Cold start from one bundled file, ms', ...timing(report.coldStartMs.fromBundle)],
        ['Recovery of one parked turn, ms', ...timing(report.recoveryMs.oneParkedTurn)],
        [
          `Recovery after ${report.recoveryMs.afterLongChat.turns} turns, ms`,
          ...timing(report.recoveryMs.afterLongChat)
        ],
        ['CPU to start and resume, ms', ...timing(report.parkedWorker.startCpuMs)],
        ['CPU while parked, ms per second', ...timing(report.parkedWorker.cpuMsPerSecond)],
        ['Memory while parked, MB resident', ...timing(report.parkedWorker.rssMb)]
      ]
    ),
    table(
      ['Size', 'Value'],
      [
        ['Installed packages', report.package.installedPackages],
        ['Installed files', report.package.installed.files],
        ['Installed size, MB', megabytes(report.package.installed.bytes)],
        ['Worker as one file, MB', megabytes(report.bundle.worker.bytes)],
        [
          'Library with every provider as one file, MB',
          megabytes(report.bundle.withEveryProvider.bytes)
        ],
        [
          `Database after ${report.recoveryMs.afterLongChat.turns} turns, MB`,
          megabytes(report.longChatDatabaseBytes)
        ],
        ['Packages with install scripts (skipped)', report.package.withInstallScripts.join(', ')]
      ]
    )
  ]
}

const sections = [
  [await read('recovery.json'), (report) => recoverySection(report, 'Kill and reopen')],
  [
    await read('recovery-electron.json'),
    (report) => recoverySection(report, "Kill and reopen on the app's Electron runtime")
  ],
  [await read('ownership.json'), ownershipSection],
  [await read('approved-models.json'), approvedModelSection],
  [await read('bridge.json'), bridgeSection],
  [await read('measurements.json'), measurementSection],
  [await read('measurements-electron.json'), measurementSection]
].flatMap(([report, write]) => (report ? write(report) : []))
if (sections.length === 0) {
  throw new Error(`No result files in ${directory}`)
}
console.log(['# Pi Durable prototype results', ...sections].join('\n\n'))
