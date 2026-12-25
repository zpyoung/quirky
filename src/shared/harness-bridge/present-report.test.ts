import { describe, expect, it } from 'vitest'
import type { ViewNode } from '../view-spec/view-spec-types'
import { adaptReport, PRESENT_REPORT_LIMITS } from './present-report'

const TABLE = { columns: ['Package', 'Size'], rows: [['zxcvbn', '31 KB']] }

const report = (changes: Record<string, unknown> = {}) => ({
  title: 'Bundle size',
  summary: 'The bundle grew by 38 KB.',
  sections: [{ title: 'By package', table: TABLE }],
  ...changes
})

function errorPaths(raw: unknown): string[] {
  const adapted = adaptReport(raw)
  return adapted.ok ? [] : adapted.errors.map(({ path }) => path)
}

const nodeTypes = ({ type, children = [] }: ViewNode): string[] => [
  type,
  ...children.flatMap(nodeTypes)
]

function drawnTypes(sections: unknown[]): string[] {
  const adapted = adaptReport(report({ sections }))
  if (!adapted.ok) {
    throw new Error(JSON.stringify(adapted.errors))
  }
  return nodeTypes(adapted.spec.root)
}

describe('a report an agent wrote', () => {
  it('becomes one view, with the summary kept out of it', () => {
    const adapted = adaptReport(report())
    expect(adapted).toMatchObject({
      ok: true,
      template: 'report.v1',
      summary: 'The bundle grew by 38 KB.',
      spec: {
        title: 'Bundle size',
        root: {
          type: 'stack',
          children: [
            {
              type: 'section',
              props: { title: 'By package' },
              children: [{ type: 'table', props: TABLE }]
            }
          ]
        }
      }
    })
    expect(JSON.stringify(adapted.ok && adapted.spec)).not.toContain('grew by')
  })

  it('draws every kind of section with nodes that only show text', () => {
    expect(
      drawnTypes([
        { metrics: [{ label: 'Total', value: '412 KB', tone: 'bad' }] },
        { table: TABLE },
        { comparison: { columns: ['Keep'], rows: [{ label: 'Size', cells: ['+38 KB'] }] } },
        { code: { text: 'pnpm why zxcvbn', language: 'sh' } },
        { status: [{ label: 'Build', state: 'ok' }] },
        { files: [{ path: 'package.json', status: 'modified' }] }
      ])
    ).toEqual([
      'stack',
      'stack',
      'columns',
      'stat',
      'table',
      'matrix',
      'code',
      'status-list',
      'file-map'
    ])
  })

  it('wraps metrics into rows a view can hold', () => {
    const metrics = Array.from({ length: PRESENT_REPORT_LIMITS.metrics }, (_, at) => ({
      label: `Metric ${at}`,
      value: `${at}`
    }))
    expect(drawnTypes([{ metrics }]).filter((type) => type === 'stat')).toHaveLength(metrics.length)
  })

  it.each([
    ['text instead of a report', 'a table please', ['report']],
    ['a missing title', report({ title: undefined }), ['title']],
    ['a template from the future', report({ template: 'report.v9' }), ['template']],
    ['no sections', report({ sections: [] }), ['sections']],
    ['a field that is not in the contract', report({ onClick: 'run()' }), ['report']],
    [
      'a view node it may not use',
      report({ sections: [{ button: { label: 'Go' } }] }),
      ['sections[0].button']
    ],
    [
      'a raw view node',
      report({ sections: [{ type: 'mermaid', props: {} }] }),
      ['sections[0].type', 'sections[0].props']
    ],
    [
      'two contents in one section',
      report({ sections: [{ table: TABLE, code: { text: 'x' } }] }),
      ['sections[0]']
    ],
    ['an empty section', report({ sections: [{ title: 'Nothing' }] }), ['sections[0]']],
    [
      'a metric without a value',
      report({ sections: [{ table: TABLE }, { metrics: [{ label: 'Total' }] }] }),
      ['sections[1].metrics[0].value']
    ],
    [
      'metrics that are not a list',
      report({ sections: [{ metrics: { label: 'Total' } }] }),
      ['sections[0].metrics']
    ]
  ])('names the field that is wrong: %s', (_case, raw, paths) => {
    expect(errorPaths(raw)).toEqual(paths)
  })

  it.each([
    ['HTML', 'Done. <img src=x onerror=alert(1)>'],
    ['a link', 'See https://example.com for more.'],
    ['a Markdown link', 'See [the page](notes.md).'],
    ['a table', 'Sizes:\n| a | b |\n| - | - |'],
    ['a code block', 'Run:\n```sh\nrm -rf .\n```']
  ])('refuses a summary with %s', (_case, summary) => {
    expect(errorPaths(report({ summary }))).toEqual(['summary'])
  })

  it('accepts a summary that only looks like markup', () => {
    expect(
      errorPaths(report({ summary: 'Builds are < 5 s and > 90% of tests [12] pass.' }))
    ).toEqual([])
  })

  it('refuses a report over the size limit, and keeps what it says about bad ones short', () => {
    const text = 'x'.repeat(PRESENT_REPORT_LIMITS.bytes)
    expect(errorPaths(report({ sections: [{ code: { text } }] }))).toEqual(['report'])

    const sections = Array.from({ length: PRESENT_REPORT_LIMITS.sections }, () => ({
      ['k'.repeat(2000)]: {}
    }))
    const adapted = adaptReport(report({ sections }))
    expect(adapted.ok).toBe(false)
    expect(JSON.stringify(adapted).length).toBeLessThan(8 * 1024)
  })
})
