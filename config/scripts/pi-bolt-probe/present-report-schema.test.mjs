// What the `present` tool tells the model against what Quirky accepts. The plugin can't import the
// app's code, so the two are written twice.

import { expect, it } from 'vitest'
import {
  PRESENT_PARAMETERS,
  REPORT_BYTES
} from '../../../plugins/pi-bolt/src/extension/present-parameters'
import {
  adaptReport,
  PRESENT_REPORT_LIMITS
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

it.each(template.enum)('draws the %s template', (id) => {
  expect(accepts({ template: id })).toMatchObject({ ok: true, template: id })
})

it('promises the limits Quirky holds a report to', () => {
  expect(REPORT_BYTES).toBe(PRESENT_REPORT_LIMITS.bytes)
  expect(summary.maxLength).toBe(PRESENT_REPORT_LIMITS.summary)
  expect(sections.maxItems).toBe(PRESENT_REPORT_LIMITS.sections)
  expect(contents.metrics.maxItems).toBe(PRESENT_REPORT_LIMITS.metrics)
})
