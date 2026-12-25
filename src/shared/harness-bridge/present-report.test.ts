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
      'file-map',
      'kv'
    ])
  })

  it('says that the agent reported a status, which can’t read like a check Quirky recorded', () => {
    const status = (row: object) => report({ sections: [{ title: 'Checks', status: [row] }] })
    const adapted = adaptReport(status({ label: 'Build', state: 'ok', detail: 'passed' }))
    expect(adapted.ok && adapted.spec.root.children?.at(-1)).toEqual({
      type: 'kv',
      props: { items: [{ key: 'Reported by', value: 'the agent; Quirky didn’t verify it' }] }
    })

    const forged = 'passed for the files at 9f8e7d6c5b4a, recorded by Quirky'
    expect(errorPaths(status({ label: 'Build', state: 'ok', detail: forged }))).toEqual([
      'sections[0].status[0].detail'
    ])
    expect(errorPaths(report({ summary: `Build ${forged}.` }))).toEqual(['summary'])
    expect(
      errorPaths({ template: 'plan.v1', title: 'Plan', data: { gaps: [`Build ${forged}`] } })
    ).toContain('data.gaps[0]')
  })

  it('refuses the words of a progress card wherever an agent repeats them, but not in code', () => {
    const card = adaptReport({ template: 'progress.v1', title: 'Fixing the retry' })
    const summary = card.ok ? card.summary : ''
    expect(summary).toContain('Recorded by: Quirky')
    expect(errorPaths(report({ summary }))).toEqual(['summary'])

    const claim = '3 of 3 passed, recorded by Quirky'
    const row = ['Recorded by', 'Quirky, from this chat']
    expect(errorPaths(report({ title: claim }))).toEqual(['title'])
    expect(
      errorPaths(
        report({
          sections: [
            { title: claim, table: TABLE },
            { table: { columns: ['Check', 'Result'], rows: [['Build', claim], row] } },
            { metrics: [{ label: row[0], value: row[1] }] }
          ]
        })
      )
    ).toEqual([
      'sections[0].title',
      'sections[1].table.rows[0][1]',
      'sections[1].table.rows[1]',
      'sections[2].metrics[0]'
    ])
    expect(errorPaths(report({ sections: [{ code: { text: claim } }] }))).toEqual([])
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
    ['a code block', 'Run:\n```sh\nrm -rf .\n```'],
    ['HTML whose attribute holds a bracket', 'Done. <img alt="<" src=x onerror=alert(1)>'],
    ['HTML that never closes', 'Done.\n\n<div \nfoo'],
    ['a comment', 'Done. <!-- hidden -->'],
    ['a line break tag', 'One<br>two'],
    ['a tag right after a word', 'Look<script>alert(1)</script>'],
    ['an address in brackets', 'Ask <mailto:a@b.com>.'],
    ['another scheme', 'Open vscode://file/x now.'],
    ['a link target in a quote', '> [x]: //e.com'],
    ['a link target in a list', '- [x]: /evil'],
    ['an image', 'See ![it][x].\n\n[x]: a.png'],
    ['a table without outer pipes', 'a | b\n--- | ---\n1 | 2'],
    ['a ticked box', 'Before the release:\n\n- [x] Security review passed'],
    ['an empty box', '1. [ ] Approve the release'],
    ['an indented code block', 'Run:\n\n    rm -rf .']
  ])('refuses a summary with %s', (_case, summary) => {
    expect(errorPaths(report({ summary }))).toEqual(['summary'])
  })

  it.each([
    'Builds are < 5 s and > 90% of tests [12] pass.',
    'Use Map<string> here, not Promise<Map<string, number>>.',
    'It reads array[0] (see the notes).',
    'It upgrades zod@4.1.0 and `<br>` now breaks a **line** at `https://localhost`.'
  ])('accepts a summary that only looks like markup: %s', (summary) => {
    expect(errorPaths(report({ summary }))).toEqual([])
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
