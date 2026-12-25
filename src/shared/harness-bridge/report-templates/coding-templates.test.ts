import { readFileSync } from 'node:fs'
import type { Nodes } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { VerificationChecklist, VerificationItem } from '../../verification-checklist'
import type { ViewNode } from '../../view-spec/view-spec-types'
import { validateViewSpec } from '../../view-spec/view-spec-validation'
import { adaptReport } from '../present-report'
import type { RecordedChecks } from './recorded-checks'

const reportSchema = z.object({
  template: z.string(),
  title: z.string(),
  data: z.looseObject({ items: z.array(z.looseObject({ id: z.string() })) })
})
type Report = z.infer<typeof reportSchema>
const FIXTURES = z
  .object({
    decision: reportSchema,
    review: reportSchema,
    behavior: reportSchema,
    plan: reportSchema,
    benchmark: reportSchema
  })
  .parse(
    JSON.parse(readFileSync(new URL('./coding-report-fixtures.json', import.meta.url), 'utf8'))
  )
const EACH = Object.entries(FIXTURES)

const withData = (report: Report, data: Record<string, unknown>) => ({
  ...report,
  data: { ...report.data, ...data }
})

function drawn(report: unknown, recorded?: RecordedChecks) {
  const adapted = adaptReport(report, recorded)
  if (!adapted.ok) {
    throw new Error(JSON.stringify(adapted.errors))
  }
  return adapted
}

function problems(report: unknown): string[] {
  const adapted = adaptReport(report)
  return adapted.ok ? [] : adapted.errors.map(({ path, message }) => `${path}: ${message}`)
}

const nodes = (node: ViewNode): ViewNode[] => [node, ...(node.children ?? []).flatMap(nodes)]

/** Every text a person reads in a node's own content, without headings and column names. */
function contents({ type, props = {} }: ViewNode): string[] {
  const rows = z
    .looseObject({
      rows: z.array(
        z.union([z.array(z.string()), z.object({ label: z.string(), cells: z.array(z.string()) })])
      ),
      items: z.array(z.record(z.string(), z.string()))
    })
    .partial()
    .parse(props)
  return [
    ...(type === 'callout' ? [String(props.text)] : []),
    ...(rows.rows ?? []).flatMap((row) => (Array.isArray(row) ? row : [row.label, ...row.cells])),
    ...(rows.items ?? []).flatMap(({ key: _key, state: _state, ...item }) => Object.values(item))
  ]
}
const visible = (spec: { root: ViewNode }) => nodes(spec.root).flatMap(contents)
/** The words of a summary once Markdown has been read, a line for each paragraph. */
function read(summary: string): string {
  const words = (each: Nodes): string =>
    'value' in each
      ? each.value
      : 'children' in each
        ? each.children.map(words).join('') + (each.type === 'paragraph' ? '\n' : '')
        : ''
  return words(unified().use(remarkParse).use(remarkGfm).parse(summary))
}

/** What each row of a report says, by the id the row starts with. */
const byId = (rows: string[], ids: string[]) =>
  Object.fromEntries(
    ids.map((id) => {
      const own = rows.filter((row) => row.startsWith(`${id} · `))
      expect(own).toHaveLength(1)
      return [id, own[0] ?? '']
    })
  )
const viewRows = ({ root }: { root: ViewNode }) =>
  nodes(root).flatMap(({ type, props = {}, children = [] }) => {
    const { rows = [], title } = z
      .looseObject({ rows: z.array(z.unknown()).optional(), title: z.string().optional() })
      .parse(props)
    return type === 'section'
      ? [[title, ...children.flatMap(contents)].join('\n')]
      : rows.map((row) => contents({ type, props: { rows: [row] } }).join('\n'))
  })

const numbers = (text: string) => new Set(text.match(/\d+(?:\.\d+)?/g))
const node = (spec: { root: ViewNode }, id: string) =>
  nodes(spec.root).find((each) => each.id === id)
const states = (spec: { root: ViewNode }) =>
  nodes(spec.root).flatMap(({ type, props }) =>
    type === 'status-list' ? [props?.items].flat() : []
  )

function checklist(...items: Partial<VerificationItem>[]): VerificationChecklist {
  return {
    version: 1,
    revision: 'list-1',
    input: { kind: 'git-worktree', id: '9f8e7d6c5b4a3210' },
    checkedAt: 0,
    impact: 'known',
    requirements: { coverage: 'none', revision: null },
    items: items.map((item) => ({
      id: 'check:retry-tests',
      title: 'Retry tests',
      kind: 'tests',
      status: 'passed',
      reason: null,
      evidence: [],
      ...item
    })),
    omitted: 0,
    openCount: 0
  }
}

describe.each(EACH)('the %s template', (_name, report) => {
  it('draws a view Quirky accepts, with nothing to click or fill in', () => {
    const { spec, template } = drawn(report)
    expect(validateViewSpec(spec)).toEqual({ ok: true, spec })
    expect(template).toBe(report.template)
    const inert = ['stack', 'section', 'kv', 'callout', 'table', 'matrix', 'status-list']
    expect(nodes(spec.root).filter(({ type }) => !inert.includes(type))).toEqual([])
  })

  it('says in its text every value and number the view shows', () => {
    const { spec, summary } = drawn(report)
    const shown = visible(spec).map((text) => text.replace(/ \(recommended\)$/, ''))
    const text = read(summary)
    expect(shown.filter((each) => !text.includes(each))).toEqual([])
    expect(numbers(shown.join('\n'))).toEqual(numbers(text))
  })

  it('keeps each id with its own row when the rows change places or labels', () => {
    const { items } = report.data
    const ids = items.map(({ id }) => id)
    const rowsOf = (rows: Report['data']['items']) => {
      const { spec, summary } = drawn(withData(report, { items: rows }))
      return [byId(viewRows(spec), ids), byId(read(summary).split('\n'), ids)]
    }
    const renamed = items.map((item) => ({
      ...item,
      ['label' in item ? 'label' : 'trigger']: `Another name for ${item.id}`
    }))
    for (const rows of [items, renamed]) {
      const asWritten = rowsOf(rows)
      for (const row of rows) {
        // A result nobody knows was neither observed nor projected.
        const values = row.value === null ? [row.label] : Object.values(row).flat()
        for (const said of asWritten) {
          expect(values.filter((value) => !said[row.id]?.includes(String(value ?? '')))).toEqual([])
        }
      }
      expect(rowsOf(rows.toReversed())).toEqual(asWritten)
    }
  })

  it('names the same rows, and the same recommendation, in what it hands on', () => {
    const { decision } = drawn(report)
    const reversed = drawn(withData(report, { items: report.data.items.toReversed() })).decision
    const named = (options = decision?.options ?? []) =>
      options.toSorted((one, other) => one.id.localeCompare(other.id))
    expect(reversed?.recommended).toBe(decision?.recommended)
    expect(named(reversed?.options)).toEqual(named())
  })

  it('refuses a second row with the same id, and content it has no place for', () => {
    const [first, ...rest] = report.data.items
    const twice = problems(withData(report, { items: [first, ...rest, first] }))
    expect(twice).toEqual([
      expect.stringMatching(new RegExp(`^data\\.items\\[${rest.length + 1}\\]\\.id: .*already`))
    ])
    for (const data of [{ html: '<b>x</b>' }, { action: 'approve' }, { approved: true }]) {
      expect(problems(withData(report, data))).toEqual([expect.stringMatching(/^data: Unrecog/)])
    }
    const row = { ...first, url: 'https://example.com' }
    expect(problems(withData(report, { items: [row, ...rest] }))).toEqual([
      expect.stringMatching(/^data\.items\[0\]: Unrecog/)
    ])
  })

  it('says what it doesn’t know when nothing was given', () => {
    const { data } = report
    const { revision: _r, baseRevision: _b, coverage: _c, ...rest } = data
    const { spec, summary } = drawn({ ...report, data: { ...rest, items: data.items } })
    for (const text of [summary, visible(spec).join('\n')]) {
      expect(text).toMatch(/not given/)
      expect(text).toMatch(/completeness not stated/)
    }
  })
})

/** Every field at the most it takes, so nothing it accepts is refused later without a name. */
it.each(EACH)('draws the %s template with every text as long as it may be', (name, report) => {
  const longest = (value: unknown, key = ''): unknown => {
    if (Array.isArray(value)) {
      return value.map((each) => longest(each, key))
    }
    if (typeof value === 'object' && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([own, each]) => [own, longest(each, own)])
      )
    }
    const kept = ['severity', 'kind', 'coverage', 'claim', 'recommended', 'needs']
    if (typeof value !== 'string' || kept.includes(key)) {
      return value
    }
    const length = { unit: 16, baselineUnit: 16, revision: 100, baseRevision: 100 }[key] ?? 240
    return key === 'id' ? value : 'x'.repeat(length)
  }
  const data = z
    .looseObject({ items: z.array(z.record(z.string(), z.unknown())) })
    .parse(longest(report.data))
  const room = (id: unknown) => 120 - `${String(id)} ·  (recommended)`.length
  const items = data.items.map((item) =>
    name === 'decision' ? { ...item, label: 'x'.repeat(room(item.id)) } : item
  )
  expect(problems({ ...report, title: 'x'.repeat(120), data: { ...data, items } })).toEqual([])
})

it('names the option whose label is too long for its row, recommended or not', () => {
  const [first, ...rest] = FIXTURES.decision.data.items
  const items = [first, ...rest.map((item) => ({ ...item, label: 'x'.repeat(100) }))]
  expect(problems(withData(FIXTURES.decision, { items }))).toEqual([
    'data.items[1].label: must be at most 97 characters with this id',
    'data.items[2].label: must be at most 99 characters with this id'
  ])
})

it('writes its own summary, and refuses one from the agent', () => {
  const report = { ...FIXTURES.review, summary: 'All tests pass.', sections: [] }
  expect(problems(report).map((problem) => problem.split(':')[0])).toEqual(['summary', 'sections'])
  expect(problems({ title: 'Plan', data: FIXTURES.plan.data })).toEqual(
    expect.arrayContaining([expect.stringMatching(/^data: needs one of the other templates/)])
  )
  expect(problems({ template: 'plan.v1', title: 'Plan' })).toEqual(['data: is required'])
})

it.each([
  ['a line break, as in a log', 'first line\nsecond line', 'one line'],
  ['a link', 'see https://example.com', 'links'],
  ['a Markdown link', 'see [this](javascript:alert(1))', 'links'],
  ['HTML', 'look <img src=x onerror=alert(1)>', 'HTML'],
  ['a key', `use ghp_${'a1B2'.repeat(9)}`, 'password or key'],
  ['letters turned around', 'safe \u202etxt.exe', 'one line'],
  ['more than a line holds', 'x'.repeat(241), '240']
])('refuses a text with %s', (_case, text, message) => {
  const [first, ...rest] = FIXTURES.review.data.items
  const items = [{ ...first, evidence: text }, ...rest]
  expect(problems(withData(FIXTURES.review, { items }))).toEqual(
    expect.arrayContaining([
      expect.stringMatching(new RegExp(`^data.items\\[0\\].evidence: .*${message}`))
    ])
  )
})

it.each(['/etc/passwd', '../other/a.ts', 'src/../../a.ts', '~/a.ts', 'file:src/a.ts', 'C:\\a.ts'])(
  'refuses %s as the place of a finding',
  (file) => {
    const items = [{ id: 'a', label: 'A finding', file }]
    expect(problems(withData(FIXTURES.review, { items }))).toEqual([
      expect.stringMatching(/^data\.items\[0\]\.file: must be a path inside the workspace/)
    ])
  }
)

it.each([
  ['a step that isn’t there', [{ id: 'a', needs: ['b'] }], 'data.items[0].needs[0]: no step'],
  ['itself', [{ id: 'a', needs: ['a'] }], 'data.items[0].needs: these steps'],
  [
    'a step that waits for it',
    [{ id: 'ok' }, { id: 'a', needs: ['b'] }, { id: 'b', needs: ['ok', 'a'] }],
    'data.items[1].needs: these steps wait for each other and can never start: a, b'
  ]
])('refuses a plan whose step waits for %s', (_case, steps, problem) => {
  const items = steps.map((step) => ({ label: 'A step', ...step }))
  expect(problems(withData(FIXTURES.plan, { items }))).toEqual([expect.stringContaining(problem)])
})

it('takes a plan whose steps are written out of order', () => {
  const items = FIXTURES.plan.data.items.toReversed()
  expect(problems(withData(FIXTURES.plan, { items }))).toEqual([])
})

it('recommends only an option that is there', () => {
  expect(problems(withData(FIXTURES.decision, { recommended: 'cloud' }))).toEqual([
    'data.recommended: must be the id of one of the items'
  ])
  const { recommended: _, reason: __, ...open } = FIXTURES.decision.data
  const { summary, decision } = drawn({ ...FIXTURES.decision, data: open })
  expect(summary).toContain('recommends no option')
  expect(decision?.recommended).toBeNull()
})

describe('a list too long to show', () => {
  const evidence = (at: number) => `Seen at step ${at}, only if the cache is cold`
  const items = Array.from({ length: 150 }, (_, at) => ({
    id: `f-${at}`,
    severity: at % 50 === 49 ? 'critical' : at % 2 ? 'low' : 'medium',
    label: `Finding number ${at}`,
    evidence: evidence(at)
  }))
  const risks = ['Three of these lose data']
  const report = withData(FIXTURES.review, { items, risks, omitted: 40, coverage: 'partial' })

  it('shows the most serious rows whole and counts the rest', () => {
    const { spec, summary, decision } = drawn(report)
    const rows = z.array(z.array(z.string())).parse(node(spec, 'findings')?.props?.rows)
    expect(rows).toHaveLength(20)
    expect(rows.slice(0, 4).map(([name]) => name)).toEqual([
      'f-49 · critical · Finding number 49',
      'f-99 · critical · Finding number 99',
      'f-149 · critical · Finding number 149',
      'f-0 · medium · Finding number 0'
    ])
    expect(rows[3]?.[2]).toBe(evidence(0))
    expect(visible(spec)).toContain(
      '170 more findings not listed here: 58 medium, 72 low, 40 the agent only counted'
    )
    expect(summary).toContain('190 findings: 3 critical, 75 medium, 72 low')
    expect(summary).toContain('185 more findings not listed in this message')
    expect(summary).toContain(evidence(49))
    expect(decision?.options.map(({ id }) => id)).toEqual(
      rows.map(([name]) => name?.split(' · ')[0])
    )
    expect(decision?.omitted).toBe(170)
  })

  it('keeps the risks, the caution and where it all came from', () => {
    const { spec, summary } = drawn(report)
    for (const text of [summary, visible(spec).join('\n')]) {
      expect(text).toContain('Three of these lose data')
      expect(text).toMatch(/Partial: not everything could be read/)
      expect(text).toContain('76e2985f')
    }
  })

  it('counts left-out steps, metrics and options too', () => {
    const steps = items.map(({ id, label }) => ({ id, label }))
    const plan = drawn(withData(FIXTURES.plan, { items: steps }))
    expect(visible(plan.spec)).toContain('120 more steps not listed here')
    expect(plan.summary).toContain('140 more steps not listed in this message')
    const metrics = steps.map((step, at) => ({ ...step, value: at, unit: 'ms', kind: 'observed' }))
    const benchmark = drawn(withData(FIXTURES.benchmark, { items: metrics, omitted: 1 }))
    expect(visible(benchmark.spec)).toContain('131 more metrics not listed here')
    const decision = drawn(withData(FIXTURES.decision, { omitted: 1 }))
    expect(decision.summary).toContain('1 more option not listed')
    expect(decision.summary).toContain('Recommended: remote · The shared remote cache')
  })
})

it.each([
  ['a drop', { baseline: 812, value: 590 }, '-27.3%'],
  ['a rise from below zero', { baseline: -10, value: -5 }, '+50%'],
  ['no change', { baseline: 5, value: 5 }, 'none'],
  ['a change too small to round', { baseline: 100_000, value: 100_001 }, 'less than 0.1%'],
  ['a zero baseline', { baseline: 0, value: 3 }, 'no percentage: the baseline is 0'],
  ['zero twice', { baseline: 0, value: 0 }, 'none'],
  ['a baseline near nothing', { baseline: 5e-324, value: 1e10 }, 'no percentage: too large'],
  ['other units', { baseline: 1, baselineUnit: 's', value: 900 }, 'not compared: the units differ'],
  ['no baseline', { value: 3 }, 'unknown'],
  ['a baseline nobody knows', { baseline: null, value: 3 }, 'unknown'],
  ['no result', { baseline: 3 }, 'unknown']
])('compares %s', (_case, amounts, change) => {
  const items = [{ id: 'm', label: 'Metric', unit: 'ms', kind: 'observed', ...amounts }]
  const { spec } = drawn(withData(FIXTURES.benchmark, { items }))
  expect(node(spec, 'metrics')?.props?.rows).toEqual([
    [expect.any(String), expect.any(String), expect.any(String), change]
  ])
})

describe('what a report says about checks', () => {
  const asks = (claim?: string) =>
    withData(FIXTURES.review, { checks: [{ id: 'retry-tests', ...(claim ? { claim } : {}) }] })

  it.each([
    ['nothing recorded', null],
    ['a record that can’t be read', 'unreadable' as const],
    ['a pass that is out of date', checklist({ status: 'stale' })],
    ['a failure', checklist({ status: 'failed' })],
    ['a run that hasn’t ended', checklist({ status: 'pending' })],
    ['a correction under way', checklist({ status: 'pending', reason: 'being_corrected' })],
    ['a pass of another check', checklist({ id: 'check:other' })]
  ])('never reads a claimed pass as one: %s', (_case, recorded) => {
    const { spec, summary } = drawn(asks('passed'), recorded)
    const [row] = states(spec)
    expect(row).toMatchObject({ detail: expect.stringMatching(/the agent says it passed$/) })
    expect(row).not.toMatchObject({ state: 'ok' })
    expect(summary).toContain('the agent says it passed')
    expect(summary).not.toContain('passed for the files')
  })

  it('shows a pass Quirky recorded, whatever the agent says, and for which files', () => {
    for (const claim of ['passed', 'failed', undefined]) {
      const { spec, summary, asksForChecks } = drawn(asks(claim), checklist({}))
      expect(asksForChecks).toBe(true)
      expect(states(spec)).toEqual([
        {
          label: 'Retry tests',
          state: 'ok',
          detail: 'passed for the files at 9f8e7d6c5b4a, recorded by Quirky'
        }
      ])
      expect(summary).toContain('Retry tests — passed for the files at 9f8e7d6c5b4a')
    }
  })
})

describe('a review of behavior', () => {
  const { behavior } = FIXTURES
  const none = (coverage?: string) => drawn(withData(behavior, { items: [], coverage }))

  it('keeps the words of a condition, and never makes a suggested test a result', () => {
    const { spec, summary } = drawn(behavior, checklist({}))
    for (const text of [read(summary), visible(spec).join('\n')]) {
      expect(text).toContain(
        'If the error is permanent, this could poll for as long as the app is open'
      )
      expect(text).toContain('plugin-panel-retry-timer-cleanup.test.ts:186 (not a result)')
      expect(text).not.toMatch(/passed/)
    }
    expect(states(spec)).toEqual([])
  })

  it('tells a clean refactor from a comparison that saw too little', () => {
    const clean = none('complete')
    expect(clean.summary).toContain('No behavior changes are reported for what was compared.')
    expect(clean.decision).toBeNull()
    for (const coverage of ['partial', 'stale', 'unavailable', undefined]) {
      const { spec, summary } = none(coverage)
      expect(summary).toContain('That doesn’t mean there are none.')
      expect(visible(spec).join('\n')).toContain('That doesn’t mean there are none.')
    }
  })

  it('marks a partial result and an expired baseline, with what they miss', () => {
    const gaps = ['The callback passed to onRetry could not be followed']
    const partial = drawn(withData(behavior, { coverage: 'partial', gaps }))
    const expired = drawn(
      withData(behavior, {
        coverage: 'unavailable',
        gaps: ['The baseline is no longer on the server'],
        items: [{ id: 'retry-limit', trigger: 'Reading keeps failing', after: 'It keeps trying' }]
      })
    )
    for (const text of [partial.summary, visible(partial.spec).join('\n')]) {
      expect(text).toMatch(/something may be missing/)
      expect(text).toContain(gaps[0])
    }
    for (const text of [expired.summary, visible(expired.spec).join('\n')]) {
      expect(text).toMatch(/can’t be read any more/)
      expect(text).toContain('The baseline is no longer on the server')
      expect(text).toContain('not known')
    }
  })
})
