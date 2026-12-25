import { vi } from 'vitest'
import type { AnalyzerPort } from './behavior-reviews'

type Question = Parameters<AnalyzerPort['providers']['read']>
type Asked = { name: string; input: Record<string, unknown> }

export function retryChange(over: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    kind: 'retry_limit_changed',
    materiality: 'high',
    capability: { path: 'src/client.ts', symbol: 'load' },
    triggers: [{ path: 'src/app.ts', symbol: 'start', via: { name: 'load' } }],
    before: {
      conditions: [
        {
          kind: 'loop',
          runsWhen: 'holds',
          terms: [
            { op: '<', left: { is: 'name', label: 'tries' }, right: { is: 'number', value: 3 } }
          ]
        }
      ],
      limit: { value: 3 },
      citations: [{ role: 'limit', path: 'src/client.ts', range: [4, 0, 4, 20] }]
    },
    after: {
      conditions: [],
      limit: null,
      citations: [
        { role: 'limit', path: 'src/client.ts', range: [4, 0, 6, 1] },
        { role: 'call', path: 'src/client.ts', range: [4, 0, 6, 1] }
      ]
    },
    outcomes: [{ name: 'fetchPage', change: 'touched' }],
    inferred: [{ claim: 'sustained_polling', delayMs: 500 }],
    unknowns: [{ reason: 'limit_source_unproven', name: 'MAX' }],
    tests: [{ path: 'src/client.test.ts', symbol: null }],
    ...over
  }
}

export function comparison(over: Record<string, unknown> = {}) {
  return {
    status: 'ok',
    changes: [retryChange()],
    cursor: null,
    gaps: [],
    omitted: { high: 0, medium: 0, low: 0 },
    ...over
  }
}

/** Where the analyzer says a comparison can be explored. */
export const CONTEXT_ID = `context:${'a'.repeat(32)}`

const saved = { baseline: null, current: null }

/** An analyzer plugin that indexes at once. `answers` replaces what it says to one question. */
export function analyzerStandIn(
  answers: Partial<Record<string, (input: Asked['input'], call: number) => unknown>> = {}
) {
  const asked: Asked[] = []
  const usual: Record<string, (input: Asked['input']) => unknown> = {
    index_pinned_tree: ({ pin }) => ({
      status: 'ready',
      generationId: `index of ${String(pin)}`,
      complete: true,
      publishedAt: 10
    }),
    saved_indexes: () => saved,
    compare_behavior: () => comparison(),
    open_context: () => ({ resourceId: CONTEXT_ID })
  }
  const check = vi.fn<AnalyzerPort['providers']['check']>(async () => ({
    available: true,
    revision: 'one'
  }))
  const read = vi.fn(async (request: Question[0]) => {
    const { name, input } = request as Asked
    const answer = answers[name] ?? usual[name]
    // The host refuses an operation that the plugin's manifest doesn't have.
    if (!answer) {
      return { available: false as const, reason: 'incompatible' as const }
    }
    const call = asked.filter((one) => one.name === name).length
    asked.push({ name, input })
    return { available: true as const, result: (await answer(input, call)) as never }
  })
  return { asked, check, read, port: { providers: { check, read } } satisfies AnalyzerPort }
}
