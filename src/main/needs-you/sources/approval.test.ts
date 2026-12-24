import { describe, expect, it } from 'vitest'
import type { AskRegistryEvent } from '../../../shared/fork-ask-question-tool/ask-question-schema'
import type { NeedsYouResolution } from '../../../shared/needs-you/needs-you-types'
import { ApprovalSource, askEndResolution } from './approval'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

const SPEC = {
  questions: [
    {
      id: 'approve',
      type: 'confirm' as const,
      question: 'Claude wants to: force-push the branch\nIt rewrites 3 commits.\n- cannot be undone'
    }
  ]
}

function confirmed(value: boolean): AskRegistryEvent['result'] {
  return { answers: { approve: { value, source: 'input' } }, skipped: [], summary: '' }
}

function event(overrides: Partial<AskRegistryEvent> = {}): AskRegistryEvent {
  return {
    seq: 1,
    epoch: 'e1',
    askId: 'ask_1',
    paneKey: 'tab-1:leaf-1',
    worktreeId: 'repo-1::/work/picker',
    status: 'registered',
    spec: SPEC,
    ...overrides
  }
}

function setup(requestId: string | null = 'approval-force-push') {
  const { ledger, dispose } = sourceTestLedger(() => 9_000)
  const source = new ApprovalSource({
    ledger: () => ledger,
    requestIdOf: () => requestId,
    now: () => 9_000
  })
  const open = () => ledger.snapshot().filter((item) => item.kind === 'approval')
  const ended = () => ledger.recent(9_000).filter((item) => item.kind === 'approval')
  return { source, open, ended, dispose }
}

describe('ApprovalSource', () => {
  it('records an approval ask with its title, its detail and the agent that asks', () => {
    const { source, open, dispose } = setup()

    source.observe(event())

    expect(open()).toEqual([
      expect.objectContaining({
        holdKey: 'approval:local:ask_1',
        title: 'Claude wants to: force-push the branch',
        context: 'It rewrites 3 commits.\n- cannot be undone',
        answerShape: 'approve-reject',
        counted: true,
        origin: expect.objectContaining({ agentLabel: 'Claude', paneKey: 'tab-1:leaf-1' })
      })
    ])
    dispose()
  })

  it('ignores an ask that is not an approval', () => {
    const { source, open, dispose } = setup('req-123')
    source.observe(event())
    expect(open()).toEqual([])
    dispose()
  })

  it.each([
    ['avatar-floor-1', 'The avatar'],
    ['avatar-floor-verified-1', 'The avatar'],
    ['avatar-floor-bot-1', 'Shepherd'],
    ['avatar-floor-verified-bot-1', 'Shepherd']
  ])('records the confirmation %s as a counted approval', (requestId, requester) => {
    const { source, open, dispose } = setup(requestId)
    source.observe(
      event({
        spec: {
          questions: [
            { ...SPEC.questions[0], id: 'allow', question: `${requester} wants to: merge PR 12` }
          ]
        }
      })
    )
    expect(open()).toEqual([
      expect.objectContaining({
        holdKey: 'approval:local:ask_1',
        answerShape: 'approve-reject',
        counted: true,
        origin: expect.objectContaining({ agentLabel: requester })
      })
    ])
    dispose()
  })

  it.each<[string, Partial<AskRegistryEvent>, NeedsYouResolution]>([
    [
      'approved',
      { status: 'answered', result: confirmed(true) },
      { by: 'you', reason: 'answered', answerLabel: 'Approved', at: 9_000 }
    ],
    [
      'rejected',
      { status: 'answered', result: confirmed(false) },
      { by: 'you', reason: 'answered', answerLabel: 'Rejected', at: 9_000 }
    ],
    [
      'declined',
      { status: 'declined' },
      { by: 'you', reason: 'answered', answerLabel: 'Rejected', at: 9_000 }
    ],
    ['timed out', { status: 'timed_out' }, { by: 'source', reason: 'timed-out', at: 9_000 }],
    ['unavailable', { status: 'unavailable' }, { by: 'source', reason: 'source-gone', at: 9_000 }]
  ])('ends as %s', (_name, end, resolution) => {
    const { source, open, ended, dispose } = setup()
    source.observe(event())

    source.observe(event(end))

    expect(open()).toEqual([])
    expect(ended()[0]?.resolution).toEqual(resolution)
    dispose()
  })
})

describe('askEndResolution', () => {
  it.each([
    [true, 'Approved'],
    [false, 'Rejected']
  ] as const)('labels a floor confirmation answered %s as %s', (value, answerLabel) => {
    expect(
      askEndResolution(
        {
          status: 'answered',
          result: { answers: { allow: { value, source: 'input' } }, skipped: [], summary: '' }
        },
        'approval'
      )
    ).toEqual({ by: 'you', reason: 'answered', answerLabel })
  })

  it('labels an answered ask by the first line of its summary', () => {
    expect(
      askEndResolution(
        {
          status: 'answered',
          result: { answers: {}, skipped: [], summary: 'Which region? Europe\nSecond line' }
        },
        'ask'
      )
    ).toEqual({ by: 'you', reason: 'answered', answerLabel: 'Which region? Europe' })
  })
})
