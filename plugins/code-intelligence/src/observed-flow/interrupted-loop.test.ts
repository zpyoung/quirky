import { expect, it } from 'vitest'
import { LOOP_RUNS, LOOP_STEPS, loopBinding } from '../fixtures/interrupted-loop'
import { LOOP_RELAUNCH, LOOP_SESSION } from '../fixtures/interrupted-loop-workspace'
import { matchedWorkspace, orderRows, stepRows } from '../fixtures/matched-run'

const UNINSTRUMENTED = [
  ['LoopDriver.runIteration', 'unknown', 'not_instrumented'],
  // One row for each of the two calls.
  ['LoopDriver.run', 'unknown', 'not_instrumented'],
  ['LoopDriver.run', 'unknown', 'not_instrumented'],
  ['relaunchLoopAgent', 'unknown', 'not_instrumented'],
  ['deliverIterationPrompt', 'unknown', 'not_instrumented']
]
const REFUSED = { unsupported_version: 0, malformed_event: 0, revision_conflict: 0 }

it.each([
  {
    name: 'recovered',
    status: 'ok',
    rows: [
      ['relaunchAgentInNewTab', 'observed', [2]],
      ['sendAgentPrompt', 'observed', [1, 3]]
    ],
    order: [
      [1, []],
      [2, [[1, 'sequence']]],
      [
        3,
        [
          [2, 'sequence'],
          [1, 'link']
        ]
      ],
      [4, [[3, 'sequence']]]
    ],
    retry: 3,
    coverage: {
      steps: { observed: 2, ambiguous: 0, unknown: 5, instrumented: 2 },
      matches: { explicit: 3, inferred: 0, ambiguous: 0, unmatched: 1 },
      spans: { held: 4, expected: 4 },
      refused: REFUSED,
      missingParents: 0,
      streams: [{ held: 4, expected: 4, sampling: 1, missing: [], omittedMissing: 0 }],
      omittedStreams: 0
    }
  },
  {
    name: 'failed',
    status: 'partial',
    rows: [
      // The launch ran. Its span was left out, and the answer must not turn that into "didn't run".
      ['relaunchAgentInNewTab', 'unknown', 'no_span'],
      ['sendAgentPrompt', 'observed', [1, 4]]
    ],
    order: [
      [1, []],
      [2, [[1, 'sequence']]],
      [
        4,
        [
          [2, 'sequence'],
          [1, 'link']
        ]
      ],
      [
        5,
        [
          [4, 'sequence'],
          [2, 'link']
        ]
      ]
    ],
    retry: 4,
    coverage: {
      steps: { observed: 1, ambiguous: 0, unknown: 6, instrumented: 2 },
      matches: { explicit: 2, inferred: 0, ambiguous: 0, unmatched: 2 },
      spans: { held: 4, expected: 5 },
      refused: REFUSED,
      missingParents: 0,
      streams: [
        { held: 4, expected: 5, sampling: 0.8, missing: [{ from: 3, to: 3 }], omittedMissing: 0 }
      ],
      omittedStreams: 0
    }
  }
] as const)(
  'replays the $name path of an interrupted Loop, also after a restart',
  async ({ name, status, rows, order, retry, coverage }) => {
    const { host, imported, match, restart } = await matchedWorkspace()
    const { run, text } = LOOP_RUNS[name]
    const binding = loopBinding(host.workspaceId, run)
    const approvalId = await imported(text, { binding })
    const answer = await match(approvalId)

    expect(answer).toMatchObject({
      status,
      generation: { source: { tree: 'head', headCommit: 'a'.repeat(40) }, complete: true },
      run: { approvalId, binding, provenance: { basis: 'imported' }, pipelineAttempt: null },
      files: [{ use: 'step_manifest' }],
      absence: 'not_established',
      checkOutcomes: 'unavailable',
      coverage
    })
    expect(stepRows(answer)).toEqual([...UNINSTRUMENTED, ...rows])
    expect(orderRows(answer)).toEqual(order)

    const [first] = answer.spans
    const again = answer.spans.find(({ sequence }) => sequence === retry)
    const place = { path: LOOP_SESSION, symbol: 'sendAgentPrompt' }
    expect(first?.match).toMatchObject({ status: 'explicit', basis: ['step_manifest'], place })
    expect(answer).toMatchObject({
      attempts: [
        {
          place,
          relation: 'linked',
          spans: [
            { span: first?.id, repeats: [], outcome: 'reported_error' },
            { span: again?.id, repeats: [first?.id], outcome: 'reported_ok' }
          ]
        }
      ],
      failures: [{ span: first?.id, effect: 'uncertain', repeatedBy: [again?.id] }]
    })

    restart()
    expect(await match(approvalId)).toEqual(answer)
  }
)

it('keeps a file that the run did not record out of the answer', async () => {
  const { host, imported, match } = await matchedWorkspace()
  const { run, text } = LOOP_RUNS.recovered
  const approvalId = await imported(text, { binding: loopBinding(host.workspaceId, run) })
  const forged = LOOP_STEPS.replace('sendAgentPrompt', 'relaunchLoopAgent')
  const answer = await match(approvalId, { files: [{ text: forged }] })
  expect(answer).toMatchObject({
    files: [{ use: null, reason: 'not_recorded_by_run' }],
    coverage: { steps: { observed: 0, instrumented: { unknown: 'step_manifest_not_given' } } }
  })
  expect(answer.spans.map(({ match: { status, reason } }) => [status, reason])).toEqual(
    Array.from({ length: 4 }, () => ['unmatched', 'step_manifest_not_given'])
  )
  expect(new Set(answer.steps.map(({ observation }) => observation.reason))).toEqual(
    new Set(['instrumentation_unknown'])
  )
})

it('says when the declared function is not in the pinned source', async () => {
  const { host, imported, match } = await matchedWorkspace({
    files: { [LOOP_SESSION]: 'export async function sendAgentPrompt() {}\n' }
  })
  const { run, text } = LOOP_RUNS.recovered
  const approvalId = await imported(text, { binding: loopBinding(host.workspaceId, run) })
  const answer = await match(approvalId, {
    start: { path: LOOP_SESSION, symbol: 'sendAgentPrompt' }
  })
  expect(stepRows(answer)).toEqual([['sendAgentPrompt', 'observed', [1, 3]]])
  expect(answer.spans[1]?.match).toMatchObject({
    status: 'unmatched',
    reason: 'declared_place_not_in_index',
    place: null
  })
  expect(JSON.stringify(answer)).not.toContain(LOOP_RELAUNCH)
})
