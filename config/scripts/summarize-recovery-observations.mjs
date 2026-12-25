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

export function summarizeRecoveryObservations(report, reference) {
  const observations = report
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  if (observations.length === 0) {
    throw new Error('The recovery fixtures recorded no observations')
  }
  const titles = ['Request', 'Owner', 'Exit point', 'Lost', ...COLUMNS.map(([title]) => title)]
  return [
    '## Recovery fixtures',
    '',
    tableRow([...titles, 'What is left']),
    tableRow(Array(titles.length + 1).fill('---')),
    ...observations.map(({ request, owner, exit, lost, counters, outcome }) =>
      tableRow([
        request,
        owner,
        exit,
        lost,
        ...COLUMNS.map(([, key]) => counters[key] ?? 'not counted'),
        outcome
      ])
    ),
    '',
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
