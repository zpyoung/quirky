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

/** The same from a host whose verifier found that a reviewed scenario's code changed since. */
export function readyWithRequirements(): Record<string, unknown> {
  const text = 'R4: Not verified.'
  return {
    ...readyBehavior(),
    summary: `text\n${text}`,
    requirements: {
      state: 'ready',
      text,
      findings: {
        checkedAtMs: 1_797_082_800_000,
        verification: 'read',
        complete: true,
        comparedComplete: true,
        changed: [
          {
            requirementId: 'R4',
            scenarios: [{ id: 'SC-3', title: 'Keep a later edit' }],
            hasMoreScenarios: false,
            verdict: 'unverified',
            recorded: 'met',
            why: ['files_changed'],
            changes: [{ kind: 'exit_removed', symbol: 'undoFile' }],
            hasMoreChanges: false,
            hasUnclearChange: false
          }
        ],
        changedOmitted: 0,
        others: { contradicted: 1, unverified: 2 },
        unlinkedChanges: 0
      }
    }
  }
}
