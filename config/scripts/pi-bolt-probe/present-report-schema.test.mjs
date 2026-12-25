// What the `present` tool tells the model against what Quirky accepts. The plugin can't import the
// app's code, so the two are written twice.

import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  EVIDENCE_FIELDS,
  PRESENT_PARAMETERS,
  REPORT_BYTES,
  TEMPLATE_FIELDS
} from '../../../plugins/pi-bolt/src/extension/present-parameters'
import {
  adaptReport,
  PRESENT_REPORT_LIMITS,
  REPORT_TEMPLATE_IDS
} from '../../../src/shared/harness-bridge/present-report'

const { sections, summary, template } = PRESENT_PARAMETERS.properties
const { title: _title, ...contents } = sections.items.properties

/** The largest value a schema allows, cut short where a list or text would only repeat itself. */
function sample(schema) {
  if (schema.enum) {
    return schema.enum.at(-1)
  }
  if (schema.type === 'object') {
    return Object.fromEntries(
      Object.entries(schema.properties).map(([key, value]) => [key, sample(value)])
    )
  }
  return schema.type === 'array' ? [sample(schema.items)] : 'text'
}

const accepts = (changes) =>
  adaptReport({
    title: 'Report',
    summary: 'Done.',
    sections: [{ code: { text: 'x' } }],
    ...changes
  })

it.each(Object.keys(contents))('draws a %s section written to the schema', (kind) => {
  const content = sample(contents[kind])
  expect(accepts({ sections: [{ title: 'Section', [kind]: content }] })).toMatchObject({ ok: true })
})

const FIXTURES = Object.values(
  JSON.parse(
    readFileSync(
      new URL(
        '../../../src/shared/harness-bridge/report-templates/coding-report-fixtures.json',
        import.meta.url
      ),
      'utf8'
    )
  )
)
const fieldsIn = (text = '') =>
  text
    .replaceAll(/\([^)]*\)/g, '')
    .split(', ')
    .map((field) => field.trim().match(/^\w+/)[0])

it('offers every template Quirky draws', () => {
  expect(accepts({ template: 'report.v1' })).toMatchObject({ ok: true, template: 'report.v1' })
  expect(adaptReport({ template: 'progress.v1', title: 'Progress' })).toMatchObject({ ok: true })
  expect(Object.keys(TEMPLATE_FIELDS)).toEqual(FIXTURES.map((report) => report.template))
  expect(template.enum).toEqual([...REPORT_TEMPLATE_IDS])
})

it.each(FIXTURES)('names every field $template takes', ({ template: id, title, data }) => {
  const told = TEMPLATE_FIELDS[id]
  const unknownFields = (row, own) => {
    const adapted = adaptReport({ template: id, title, data: { ...own, items: [row] } })
    return adapted.ok
      ? []
      : adapted.errors.flatMap(({ message }) => message.match(/Unrecognized key.*/) ?? [])
  }
  const all = (fields) => Object.fromEntries(fields.map((field) => [field, 'text']))
  const items = fieldsIn(told.items)
  const beside = [...fieldsIn(EVIDENCE_FIELDS), ...(told.data ? fieldsIn(told.data) : [])]
  expect(unknownFields(all(items), all(beside))).toEqual([])
  expect(items).toEqual(expect.arrayContaining(Object.keys(Object.assign({}, ...data.items))))
  expect(beside).toEqual(
    expect.arrayContaining(Object.keys(data).filter((field) => field !== 'items'))
  )
})

it('stays small, since every request carries it', () => {
  expect(JSON.stringify(PRESENT_PARAMETERS).length).toBeLessThan(4000)
})

it('promises the limits Quirky holds a report to', () => {
  expect(REPORT_BYTES).toBe(PRESENT_REPORT_LIMITS.bytes)
  expect(summary.maxLength).toBe(PRESENT_REPORT_LIMITS.summary)
  expect(sections.maxItems).toBe(PRESENT_REPORT_LIMITS.sections)
  expect(contents.metrics.maxItems).toBe(PRESENT_REPORT_LIMITS.metrics)
})
