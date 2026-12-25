// A comparison as a host sends it: a retry that lost its limit.

export const RETRY_FILE = 'src/retry.ts'

export const passage = (side: 'before' | 'after', path: string, line: number) => ({
  side,
  path,
  line,
  endLine: line + 1
})

export function retryChange(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'c1',
    kind: 'retry_limit_changed',
    materiality: 'high',
    capability: { path: RETRY_FILE, symbol: 'load' },
    triggers: [{ path: 'src/app.ts', symbol: 'start' }],
    before: { limit: { value: 3 }, conditions: [], passages: [passage('before', RETRY_FILE, 12)] },
    after: { limit: null, conditions: [], passages: [passage('after', RETRY_FILE, 12)] },
    outcomes: [],
    risks: [{ claim: 'sustained_polling' }],
    unknowns: [{ reason: 'callers_not_followed' }],
    tests: [{ path: 'src/retry.test.ts', symbol: null }],
    ...over
  }
}

export function readyBehavior(
  changes: Record<string, unknown>[] = [retryChange()],
  review: Record<string, unknown> = {}
): Record<string, unknown> {
  const version = { generation: 'g', complete: true, capturedAt: 0 }
  return {
    state: 'ready',
    summary: 'text',
    review: {
      basis: 'pinned-trees',
      before: version,
      after: version,
      partial: false,
      changes,
      omitted: 0,
      notCompared: 0,
      ...review
    }
  }
}
