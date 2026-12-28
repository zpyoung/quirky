import { describe, expect, it } from 'vitest'
import { deliverRunExport, redactedRunSummary, runSummariesJson } from './run-export.js'

type FakeNode = {
  tag: string
  children: FakeNode[]
  value: string
  readonly: boolean
  textContent: string | undefined
  replaceChildren(...next: FakeNode[]): void
  addEventListener(name: string, handler: () => void): void
}

function fakeEl(
  tag: string,
  attrs: Record<string, unknown> = {},
  children: FakeNode[] = []
): FakeNode {
  const node: FakeNode = {
    tag,
    children,
    value: '',
    readonly: attrs['readonly'] === true,
    textContent: typeof attrs['text'] === 'string' ? attrs['text'] : undefined,
    replaceChildren(...next: FakeNode[]) {
      node.children = next
    },
    addEventListener() {}
  }
  return node
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('missing fixture value')
  }
  return value
}

const secretRun = {
  runId: 'run_1',
  scopeId: 'folder:/Users/someone/project',
  pipelineId: 'feature',
  pipelineName: 'Feature token=supersecretvalue123',
  oneOff: true,
  status: 'completed',
  currentStageId: null,
  revision: 3,
  definition: { kind: 'snapshot', id: 'feature', revision: 2, digest: 'abc', rawYaml: 'leak-me' },
  startedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T01:00:00.000Z',
  finishedAt: '2026-01-01T01:00:00.000Z',
  archivedAt: null,
  coverage: 'complete',
  cost: { currency: 'USD', micros: 1250000, quality: 'reported', diagnostic: 'leak-me-too' },
  diagnostic: 'leak-me',
  goal: 'leak-me'
}

describe('redactedRunSummary', () => {
  it('keeps only allowlisted fields and scrubs free text', () => {
    const summary = redactedRunSummary(secretRun)
    expect(summary).toEqual({
      runId: 'run_1',
      scopeId: expect.not.stringContaining('/Users/someone'),
      pipelineId: 'feature',
      pipelineName: expect.not.stringContaining('supersecretvalue123'),
      oneOff: true,
      status: 'completed',
      currentStageId: null,
      revision: 3,
      definition: { kind: 'snapshot', id: 'feature', revision: 2, digest: 'abc' },
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T01:00:00.000Z',
      finishedAt: '2026-01-01T01:00:00.000Z',
      archivedAt: null,
      coverage: 'complete',
      cost: { currency: 'USD', micros: 1250000, quality: 'reported' }
    })
    const json = runSummariesJson([secretRun])
    expect(json).not.toContain('leak-me')
    expect(json).not.toContain('supersecretvalue123')
    expect(JSON.parse(json).runs).toHaveLength(1)
  })

  it('exports an empty list as an empty runs array', () => {
    expect(JSON.parse(runSummariesJson([]))).toEqual({ runs: [] })
  })
})

describe('deliverRunExport', () => {
  it('leaves selectable JSON even when downloading is refused', () => {
    const slot = fakeEl('div')
    const result = deliverRunExport(
      { el: fakeEl },
      {
        runs: [secretRun],
        slot,
        lang: 'en',
        download: () => {
          throw new Error('blocked by sandbox')
        }
      }
    )
    expect(result.downloaded).toBe(false)
    const box = must(slot.children.find((child) => child.tag === 'textarea'))
    expect(box.value).toContain('"run_1"')
    expect(box.readonly).toBe(true)
  })

  it('reports a successful download attempt', () => {
    const slot = fakeEl('div')
    const seen: string[] = []
    const result = deliverRunExport(
      { el: fakeEl },
      {
        runs: [secretRun],
        slot,
        lang: 'en',
        download: (text: string) => {
          seen.push(text)
        }
      }
    )
    expect(result.downloaded).toBe(true)
    expect(must(seen[0])).toContain('"runs"')
  })
})
