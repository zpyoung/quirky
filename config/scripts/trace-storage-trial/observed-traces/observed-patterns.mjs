const bash = (outcome) => ({ type: 'tool', name: 'bash', outcome })
const edit = (outcome) => ({ type: 'tool', name: 'edit', outcome })
const NO_FORK = { run: 'no-fork', attempt: 'no-fork' }

/**
 * The questions a person asks of a real trace. Observe keeps no fingerprint of a call's arguments, so
 * only `retryOf` says that a call had the same ones. `bashSuccessNext` also finds the calls with other
 * arguments right after a failure, which `retriedToSuccess` must leave out.
 */
export function observedPatterns(events) {
  const parent = events.find(({ origin }) => origin?.kind === 'fork')?.origin.parent ?? NO_FORK
  return {
    failedCall: { kind: 'call', step: bash('failure') },
    absentCall: { kind: 'call', step: { type: 'tool', name: 'grep', outcome: 'failure' } },
    retriedToSuccess: { kind: 'retry', first: bash('failure'), second: bash('success') },
    repeatedFailure: { kind: 'retry', first: bash('failure'), second: bash('failure') },
    bashSuccessNext: {
      kind: 'sequence',
      first: bash('failure'),
      second: bash('success'),
      gap: 'next'
    },
    recoveredEdit: {
      kind: 'sequence',
      first: edit('failure'),
      second: edit('success'),
      gap: 'later'
    },
    forks: { kind: 'linked', parent: { run: parent.run, attempt: parent.attempt } }
  }
}
