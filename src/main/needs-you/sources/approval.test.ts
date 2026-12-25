import { describe, expect, it } from 'vitest'
import { AVATAR_ORIGINAL_TEXT_MAX } from '../../../shared/avatar/avatar-types'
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

  it('says how much of a long approval it left out, and where to read the rest', () => {
    // the round-22 cleanup card's own lines, doubled to the 46 worktrees that overflow the card
    const names = [
      'boss-wave-finish',
      'chore-rate-limit',
      'chore-webhook-signature',
      'docs-config-loading',
      'docs-link-preview',
      'docs-modal-focus',
      'docs-rate-limit',
      'docs-session-timeout',
      'feat-log-rotation',
      'feat-login-redirect',
      'feat-token-refresh',
      'feat-undo-delete',
      'fix-session-timeout',
      'refactor-env-validation',
      'refactor-markdown-tables',
      'refactor-sort-order',
      'refactor-version-check',
      'spike-markdown-tables',
      'wave-balance-check',
      'wrk-22-clear-out-the-screenshots-and',
      'wrk-28-best-wave-title',
      'wrk-29-sell-button-amount',
      'wrk17-sim/base'
    ]
    const worktrees = [...names, ...names.map((name) => `${name}-2`)].map(
      (name) =>
        `workday-runewright / ${name}\ne30a1185-d479-4565-bd12-82c1ef8edb7d::/Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-runewright/${name}`
    )
    const detail = [
      'It is destructive.',
      "It can't be undone.",
      '',
      'Host: local',
      ...worktrees,
      'Checked as merged, with no unsaved or unique local files at risk. Each is checked again before removal. Changed or unsafe worktrees stay and are reported. This approves only the worktrees listed above.'
    ].join('\n')
    const question = `The avatar wants to: Remove these 46 merged worktrees from Quirky and git\n${detail}`
    const { source, open, dispose } = setup()

    source.observe(event({ spec: { questions: [{ ...SPEC.questions[0], question }] } }))

    const [item] = open()
    for (const [shown, full] of [
      [item?.context, detail],
      [item?.originalText, question]
    ] as const) {
      const notice =
        /\n\n… ([\d,]+) more characters aren't shown here\. Open where this came from to read all of it before you answer\.$/.exec(
          shown ?? ''
        )
      expect(notice).not.toBeNull()
      expect(shown?.length).toBeLessThanOrEqual(AVATAR_ORIGINAL_TEXT_MAX)
      const kept = (shown ?? '').slice(0, notice?.index)
      expect(full.startsWith(`${kept}\n`)).toBe(true)
      expect(Number(notice?.[1].replace(/,/g, ''))).toBe(full.length - kept.length)
    }
    dispose()
  })

  it('keeps a change you must review whole, and drops the claim from an ask the floor did not raise', () => {
    const detail = Array.from({ length: 400 }, (_, line) => `+  - step ${line}`).join('\n')
    const review = { pluginKey: 'quirky.pipelines', projectKey: 'project:shop', recordId: 'fix' }
    const asked = event({
      spec: {
        questions: [
          { ...SPEC.questions[0], question: `The avatar wants to: Edit pipeline “Fix”\n${detail}` }
        ],
        review
      }
    })
    const floor = setup('avatar-floor-verified-1')
    floor.source.observe(asked)
    expect(detail.length).toBeGreaterThan(AVATAR_ORIGINAL_TEXT_MAX)
    expect(floor.open()).toEqual([expect.objectContaining({ context: detail, review })])
    floor.dispose()

    const agent = setup()
    agent.source.observe(asked)
    expect(agent.open()[0]).not.toHaveProperty('review')
    expect(agent.open()[0]?.context?.length).toBeLessThanOrEqual(AVATAR_ORIGINAL_TEXT_MAX)
    agent.dispose()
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
