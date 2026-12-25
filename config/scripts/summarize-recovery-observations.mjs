import { readFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const REFERENCE = 'docs/reference/recovery-guarantees.md'
const COLUMNS = [
  ['Runs', 'runsCreated'],
  ['Launch requests', 'launchRequests'],
  ['Sessions started', 'sessionsStarted'],
  ['Bound to a run', 'sessionsBoundToRuns'],
  ['Bound to a Workstream', 'sessionsBoundToWorkstreams'],
  ['Prompts delivered', 'promptsDelivered'],
  ['Tabs opened', 'tabsOpened'],
  ['Shells started', 'shellsStarted']
]

function tableRow(cells) {
  return `| ${cells.join(' | ')} |`
}

function unknownsSection(reference) {
  const [, section] = /^## Unknowns\n+([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(reference) ?? []
  if (!section?.trim()) {
    throw new Error(`${REFERENCE} has no Unknowns section to report`)
  }
  return section.trim()
}

const QUALIFICATION = 'reviewed issue pipeline'
const QUALIFICATION_COLUMNS = [
  ...COLUMNS.slice(0, 4),
  ['Answers applied', 'answersApplied'],
  ['Stages passed', 'stagesPassed'],
  ['Verified', 'verified'],
  ['Approved, not verified', 'approved'],
  ['Passed review, reviewer unchecked', 'reviewUnchecked'],
  ['Checks run', 'checksRun'],
  ['Deliveries claimed', 'deliveriesClaimed']
]

function table(titles, rows) {
  return [tableRow(titles), tableRow(Array(titles.length).fill('---')), ...rows.map(tableRow)]
}

function buildRows({ headSha, checkedOutSha, plugins, routes }) {
  return [
    ['Pull request head', headSha ?? 'not a pull request'],
    ['Checked out', checkedOutSha],
    ...Object.entries(plugins).map(([plugin, { version, workerSha256 }]) => [
      plugin,
      `${version}, fixture worker bundle sha256 ${workerSha256}`
    ]),
    ...Object.entries(routes)
  ]
}

function qualificationSection(rows) {
  if (rows.length === 0) {
    return []
  }
  const builds = new Set(rows.flatMap(({ build }) => (build ? [JSON.stringify(build)] : [])))
  return [
    '## Reviewed issue workflow',
    '',
    ...[...builds].flatMap((build) => [
      ...table(['Measured on', 'Value'], buildRows(JSON.parse(build))),
      ''
    ]),
    ...table(
      ['Case', 'Owner', 'Start route', ...QUALIFICATION_COLUMNS.map(([title]) => title)],
      rows.map(({ scenario, owner, startRoute, counts }) => [
        scenario,
        owner,
        startRoute ?? 'none',
        ...QUALIFICATION_COLUMNS.map(([, key]) => counts[key] ?? 'not counted')
      ])
    ),
    ''
  ]
}

export function summarizeRecoveryObservations(report, reference) {
  const observations = report
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  if (observations.length === 0) {
    throw new Error('The recovery fixtures recorded no observations')
  }
  const titles = ['Request', 'Owner', 'Exit point', 'Lost', ...COLUMNS.map(([title]) => title)]
  const exits = observations.filter(({ request }) => request !== QUALIFICATION)
  return [
    '## Recovery fixtures',
    '',
    ...table(
      [...titles, 'What is left'],
      exits.map(({ request, owner, exit, lost, counters, outcome }) => [
        request,
        owner,
        exit,
        lost,
        ...COLUMNS.map(([, key]) => counters[key] ?? 'not counted'),
        outcome
      ])
    ),
    '',
    ...qualificationSection(observations.filter(({ request }) => request === QUALIFICATION)),
    '## Unknowns',
    '',
    unknownsSection(reference),
    ''
  ].join('\n')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.stdout.write(
    summarizeRecoveryObservations(
      readFileSync(process.argv[2], 'utf8'),
      readFileSync(REFERENCE, 'utf8')
    )
  )
}
