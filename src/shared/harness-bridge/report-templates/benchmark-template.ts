// `benchmark.v1`: numbers against a baseline. It works out a percentage only where one means
// something, and says why where it doesn't.

import { z } from 'zod'
import { codingTemplate } from './coding-template'
import {
  calloutNodes,
  counted,
  eachIdOnce,
  evidenceFields,
  itemId,
  leftOut,
  line,
  TEMPLATE_ROWS
} from './template-fields'

const SHOWN = 20
const IN_TEXT = 10

const unit = line.refine((text) => text.length <= 16, 'must be at most 16 characters')

const metric = z.strictObject({
  id: itemId,
  label: line,
  value: z.number().optional(),
  baseline: z.number().optional(),
  unit: unit.optional(),
  baselineUnit: unit.optional(),
  kind: z.enum(['observed', 'projected']),
  samples: z.int().min(0).optional()
})
type Metric = z.infer<typeof metric>

const amount = (value: number | undefined, of: string | undefined): string =>
  value === undefined ? 'unknown' : `${value} ${of ?? '(unit not given)'}`

function change({ value, baseline, unit: after, baselineUnit: before = after }: Metric): string {
  if (value === undefined || baseline === undefined) {
    return 'unknown'
  }
  if (before !== after) {
    return 'not compared: the units differ'
  }
  if (value === baseline) {
    return 'none'
  }
  if (baseline === 0) {
    return 'no percentage: the baseline is 0'
  }
  const percent = ((value - baseline) / Math.abs(baseline)) * 100
  if (!Number.isFinite(percent)) {
    return 'no percentage: too large'
  }
  const rounded = Math.abs(percent).toFixed(1).replace(/\.0$/, '')
  return rounded === '0' ? 'less than 0.1%' : `${percent > 0 ? '+' : '-'}${rounded}%`
}

function result({ value, unit: of, kind, samples }: Metric): string {
  const runs = samples === undefined ? 'samples not given' : counted(samples, 'sample')
  return value === undefined ? 'unknown' : `${amount(value, of)} (${kind}, ${runs})`
}

const schema = z.strictObject({
  items: z.array(metric).min(1).max(TEMPLATE_ROWS).superRefine(eachIdOnce),
  ...evidenceFields
})

export const benchmarkV1 = codingTemplate(schema, ({ items, omitted }) => {
  const rows = items.map((each) => ({
    name: `${each.id} · ${each.label}`,
    before: amount(each.baseline, each.baselineUnit ?? each.unit),
    after: result(each),
    change: change(each)
  }))
  const kinds = (['observed', 'projected'] as const).flatMap((kind) => {
    const count = items.filter((each) => each.kind === kind).length
    return count > 0 ? [`${count} ${kind}`] : []
  })
  const total = rows.length + omitted
  const lead = `${counted(total, 'metric')}: ${kinds.join(', ')}`
  const shown = rows.slice(0, SHOWN)
  const inText = rows.slice(0, IN_TEXT)
  return {
    lead: [lead],
    nodes: [
      ...calloutNodes('total', 'info', [lead]),
      {
        type: 'table',
        id: 'metrics',
        props: {
          columns: ['Metric', 'Baseline', 'Result', 'Change'],
          rows: shown.map((row) => [row.name, row.before, row.after, row.change])
        }
      },
      ...calloutNodes('left-out', 'info', leftOut(total, shown.length, 'metric', 'here'))
    ],
    text: [
      ...inText.map((row) => `${row.name} — ${row.before} → ${row.after} — change: ${row.change}`),
      ...leftOut(total, inText.length, 'metric', 'in this message')
    ],
    decision: null
  }
})
