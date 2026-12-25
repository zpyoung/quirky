import { describe, expect, it } from 'vitest'
import { composeResourceView } from '../../packages/plugin-sdk/resource-view-composition'
import type { ResourceViewReading } from '../../packages/plugin-sdk/resource-views'
import { PINNED_VIEW, RUN_COST_VIEW } from '../../packages/plugin-sdk/resource-views-fixtures'
import { validateViewSpec } from '../view-spec/view-spec-validation'
import { readResourceViewDefinition, resourceViewDefinition } from './resource-view-definition'

const [source] = RUN_COST_VIEW.sources
const note = { template: 'note', text: 'Costs arrive late' }
const value = { source: 'run', record: 'summary', field: 'delivery' }
const metric = { template: 'metric', label: 'Delivery', value }
const loop: { template: string; label: string; blocks: unknown[] } = {
  template: 'section',
  label: 'Loop',
  blocks: []
}
loop.blocks.push(loop)
const nested = (depth: number): object =>
  depth === 0 ? metric : { template: 'columns', blocks: [nested(depth - 1)] }

describe('a definition that an agent wrote', () => {
  it('admits the shipped example', () => {
    expect(readResourceViewDefinition(RUN_COST_VIEW)).toMatchObject({ ok: true })
  })

  it.each([
    ['another version', { version: 2 }, 'version'],
    [
      'a template of its own',
      { blocks: [{ template: 'html', html: '<b>hi</b>' }] },
      'blocks.0.template'
    ],
    ['a script beside a value', { blocks: [{ ...metric, onClick: 'alert(1)' }] }, 'blocks.0'],
    ['a field that it left out', { title: undefined }, 'title'],
    ['markup', { title: 'Cost <img src=x>' }, 'title'],
    ['a link', { description: 'See https://example.com' }, 'description'],
    ['a script link', { blocks: [{ ...note, text: 'javascript:alert(1)' }] }, 'blocks.0.text'],
    ['a path on this Mac', { description: 'From /Users/ada/plan.md' }, 'description'],
    ['a password', { description: 'Run it with --password hunter2secret9' }, 'description'],
    [
      'a login cookie in a block',
      { blocks: [{ ...metric, label: 'Cookie: session=abc123def456' }] },
      'blocks.0.label'
    ],
    [
      'a token as its key',
      { sources: [{ ...source, key: 'ya29.a0AfH6SMBxyz12345' }] },
      'sources.0.key'
    ],
    ['hidden characters', { title: 'Cost\u202eevil' }, 'title'],
    ['no label to read out', { blocks: [{ ...metric, label: ' ' }] }, 'blocks.0.label'],
    [
      'a field that isn’t a path',
      { blocks: [{ ...metric, value: { ...value, field: 'a["b"]' } }] },
      'blocks.0.value.field'
    ],
    [
      'an amount without its currency',
      { blocks: [{ ...metric, value: { ...value, format: 'money' } }] },
      'blocks.0.value'
    ],
    ['a source that it doesn’t list', { sources: [{ ...source, id: 'other' }] }, 'sources'],
    ['one source twice', { sources: [source, source] }, 'sources'],
    [
      'sections inside sections',
      { blocks: [{ ...loop, blocks: [{ ...loop, blocks: [metric] }] }] },
      'blocks.0.blocks.0.template'
    ],
    ['a loop', { blocks: [loop] }, ''],
    ['blocks nested without end', { blocks: [nested(50)] }, ''],
    ['more text than a view needs', { blocks: Array.from({ length: 900 }, () => note) }, ''],
    ['too many blocks', { blocks: Array.from({ length: 13 }, () => metric) }, 'blocks']
  ])('refuses %s', (_case, change, path) => {
    const read = readResourceViewDefinition({ ...RUN_COST_VIEW, ...change })
    expect(read).toMatchObject({
      ok: false,
      problems: expect.arrayContaining([expect.objectContaining({ path })])
    })
  })
})

it('still reads a saved view whose words a later version takes for a path or a secret', () => {
  const saved = {
    ...RUN_COST_VIEW,
    description: 'From /Users/ada/plan.md, --password hunter2secret9'
  }
  expect(resourceViewDefinition.safeParse(saved)).toMatchObject({ success: true })
})

describe('what a view is drawn from', () => {
  const words = {
    missing: 'Not available',
    sample: 'Sample',
    yes: 'Yes',
    no: 'No',
    hiddenRows: (count: number) => `${count} more`
  }
  const drawn = (view: ResourceViewReading) => {
    const spec = composeResourceView(view, { locale: 'en-US', timeZone: 'UTC', words })
    // The renderer's own rules, which it never gets to skip.
    expect(validateViewSpec(spec)).toMatchObject({ ok: true })
    return JSON.stringify(spec)
  }

  it('puts values into fixed templates and says where one is gone', () => {
    const granted = drawn(PINNED_VIEW.granted)
    for (const text of ['1 / 2', '50%', '$1.20', 'reported', 'Jan 15, 2026', '"Review"']) {
      expect(granted).toContain(text)
    }
    const revoked = drawn(PINNED_VIEW.revoked)
    expect(revoked).toContain('Not available')
    expect(revoked).not.toMatch(/\$|reported/)
  })

  it('copies hostile and oversized values as short, plain text', () => {
    const { granted } = PINNED_VIEW
    const markup = '<script>alert(1)</script>'
    const rows = Array.from({ length: 60 }, (_, index) => ({
      id: `stage.${index}`,
      value: { name: index === 0 ? markup : 'x'.repeat(5_000), status: null, attempt: 'many' }
    }))
    const [first] = granted.sources
    const hostile = drawn({
      ...granted,
      sources: first ? [{ ...first, records: rows }] : []
    })
    expect(hostile).toContain(markup)
    expect(hostile).toContain('10 more')
    expect(hostile.length).toBeLessThan(64_000)
    expect(hostile).not.toMatch(/"type":"(?:html|markdown|image|mermaid)"/)
  })
})
