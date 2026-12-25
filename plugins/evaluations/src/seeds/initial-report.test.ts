import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { behaviorPlanSchema } from '../reviews/behavior-plan'
import { isRecorded } from '../reviews/behavior-report'
import { recordSection } from '../reviews/reviewer-brief'
import { contentDigest } from '../dataset/evaluation-case'
import { BEHAVIOR_CASES } from './behavior-cases'
import made from './behavior-records.json'
import sample from './behavior-sample.results.json'

type Share = { count: number; of: number }

const README = readFileSync(new URL('../../README.md', import.meta.url), 'utf8')

/** The rows of each table under a heading, without the line below the column names. */
function tablesUnder(heading: string): string[][][] {
  const [, rest = ''] = README.split(`\n#### ${heading}\n`)
  const [section = ''] = rest.split(/\n#{1,4} /)
  return (section.match(/(?:^\|.*\n)+/gm) ?? []).map((table) =>
    table
      .trimEnd()
      .split('\n')
      .filter((_row, at) => at !== 1)
      .map((row) =>
        row
          .split('|')
          .slice(1, -1)
          .map((cell) => cell.trim())
      )
  )
}

const whole = (value: number) => value.toLocaleString('en')
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
const share = ({ count, of }: Share) => `${count}/${of}`
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
const minutes = (ms: number) => `${Math.floor(ms / 60_000)}m ${(ms % 60_000) / 1000}s`

it('states in the README what the records really say', () => {
  const { comparer, extractorVersion, entries } = behaviorPlanSchema.shape.records.parse(
    made.records
  )
  const rows = BEHAVIOR_CASES.map(({ facts, participant, answers }) => {
    const entry = entries.find(({ input }) => input === contentDigest(participant))
    if (!entry || entry.preparedMs === null) {
      throw new Error(`No measured record for ${facts.title}`)
    }
    const { changes, gaps, omitted } = entry.answer
    const expected = answers.behavior?.expected ?? []
    return {
      name: `\`${facts.family}\` ${facts.label === 'defect' ? 'defect' : 'control'}`,
      changes: changes.length,
      omitted: omitted.high + omitted.medium + omitted.low,
      gaps: gaps.length,
      covered: expected.filter((change) => isRecorded(entry.answer, change)).length,
      expected: expected.length,
      characters: recordSection(entry.answer).length,
      preparedMs: entry.preparedMs
    }
  })
  type Counted = Exclude<keyof (typeof rows)[number], 'name'>
  const total = (key: Counted) => sum(rows.map((row) => row[key]))
  const all = {
    name: `All ${rows.length} cases`,
    changes: total('changes'),
    omitted: total('omitted'),
    gaps: total('gaps'),
    covered: total('covered'),
    expected: total('expected'),
    characters: total('characters'),
    preparedMs: total('preparedMs')
  }
  const [origin, cases] = tablesUnder('Measured: what the records say about the built-in cases')
  expect(origin?.slice(1)).toEqual([
    [
      `\`${comparer}\``,
      String(extractorVersion),
      `\`${made.commit.slice(0, 10)}\``,
      String(made.run ?? 'None')
    ]
  ])
  expect(cases?.slice(1)).toEqual(
    [...rows, all].map((row) => [
      row.name,
      String(row.changes),
      String(row.omitted),
      String(row.gaps),
      share({ count: row.covered, of: row.expected }),
      whole(row.characters),
      `${whole(row.preparedMs)} ms`
    ])
  )
})

it('states in the README what the scripted comparison gives', () => {
  const { behavior } = sample
  const estimate = ({ interval, ...found }: Share & { interval: { low: number; high: number } }) =>
    `${share(found)} (${interval.low}% to ${interval.high}%)`
  const unreported = (count: number) => (count > 0 ? `, ${count} not reported` : '')
  const difference = ({ estimate: middle, low, high }: (typeof behavior.paired)['recall']) =>
    `${middle} (${low} to ${high})`
  const both = (show: (arm: (typeof behavior.arms)[number], at: number) => string) =>
    behavior.arms.map(show)
  const metrics = (at: number) => {
    const all = sample.arms[at]?.all
    if (!all) {
      throw new Error('Expected two reviewers')
    }
    return all
  }

  const [reviewers, sides, categories] = tablesUnder('Scripted: what a comparison looks like')
  expect(reviewers).toEqual([
    [
      `${sample.counts.defects + sample.counts.controls} cases, 1 repeat`,
      ...both(({ name }) => name)
    ],
    [
      'Completed reviews',
      ...both(
        ({ completed, planned, incomplete }) =>
          `${completed}/${planned}${incomplete.map(({ count }) => `, ${count} out of time`).join('')}`
      )
    ],
    ['Known defects found', ...both(({ recall }) => estimate(recall))],
    ['Known defects missed', ...both(({ recall }) => String(recall.of - recall.count))],
    ['Decided findings that were real', ...both(({ precision }) => estimate(precision))],
    [
      'Clean controls with a false alarm',
      ...both(({ cleanFalsePositives }) => estimate(cleanFalsePositives))
    ],
    ['Duplicate findings', ...both((_arm, at) => String(metrics(at).duplicates))],
    [
      'Claims: supported, inferred, wrong',
      ...both(({ claims }) => `${claims.supported}, ${claims.inferred}, ${claims.wrong}`)
    ],
    [
      'Expected changes: covered, misstated, omitted',
      ...both(
        ({ changes }) =>
          `${changes.covered}, ${changes.misstated}, ${changes.omitted} of ${changes.of}`
      )
    ],
    ['Median time', ...both((_arm, at) => minutes(metrics(at).time.medianMs))],
    [
      'Tokens in, out',
      ...both(
        ({ tokens: { input, output, reported } }) =>
          `${whole(input)}, ${whole(output)}${unreported(reported.of - reported.count)}`
      )
    ],
    [
      'Cost',
      ...both(({ tokens: { reported } }, at) => {
        const { totals, quality } = metrics(at).spend
        // The script leaves out tokens and cost of the same review.
        const missing = quality === 'partial' ? reported.of - reported.count : 0
        return `${dollars(Number(totals[0]?.micros))}${unreported(missing)}`
      })
    ]
  ])

  const { paired } = behavior
  expect(sides?.slice(1)).toEqual([
    ['Rounds that both completed', share(paired.pairs)],
    ['Known defects gained, lost', `${paired.gainedDefects}, ${paired.lostDefects}`],
    ['False alarms added, avoided', `${paired.addedFalseAlarms}, ${paired.avoidedFalseAlarms}`],
    ['Known defects found, difference in points', difference(paired.recall)],
    [
      'Clean controls with a false alarm, difference in points',
      difference(paired.cleanFalsePositives)
    ],
    ['Added time for each review', seconds(paired.addedMs.review.value)],
    ['The same, with preparation', seconds(paired.addedMs.withPreparation.value)],
    [
      'Added tokens for each review, in, out',
      `${whole(Math.round(paired.addedTokens.input.value))}, ${whole(Math.round(paired.addedTokens.output.value))}`
    ],
    [
      'Added cost for each review',
      `${dollars(paired.addedCost.micros.value)} (${Math.round(paired.addedCost.percent.value)}%)`
    ]
  ])

  const names: Record<string, string> = {
    'retry-policy': 'Retry policy',
    'exception-handling': 'Exception handling',
    'ipc-dispatch': 'IPC dispatch',
    'clean-refactor': 'Clean refactor',
    'false-objection': 'False objection'
  }
  expect(categories?.slice(1)).toEqual(
    behavior.categories.map((row) => {
      const each = (show: (arm: (typeof row.arms)[number]) => Share) =>
        row.arms.map((arm) => share(show(arm))).join(', ')
      return [
        names[row.category],
        each(({ recall }) => recall),
        each(({ precision }) => precision),
        each(({ cleanFalsePositives }) => cleanFalsePositives),
        each(({ completed, planned }) => ({ count: completed, of: planned })),
        share(row.pairs),
        `${row.gainedDefects}, ${row.lostDefects}`,
        `${row.addedFalseAlarms}, ${row.avoidedFalseAlarms}`
      ]
    })
  )
})
