import { afterEach, describe, expect, it } from 'vitest'
import { holdKeyOf, parseHoldKey, type ParsedHoldKey } from '../../shared/avatar/avatar-hold-keys'
import { AVATAR_ORIGINAL_TEXT_MAX, type InboxItemInput } from '../../shared/avatar/avatar-types'
import type { AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import { isOfferableAskRequestId } from '../fork-ask-question-tool/ask-avatar-offer'
import { createLoopItemResolver } from '../fork-loops/loop-notify'
import { setWorkspaceLabelReader } from '../needs-you/sources/item-origin'
import {
  askOfferInput,
  automationRunOfferInput,
  automationRunUpdateInput,
  decisionOfferInput,
  escalationOfferInput,
  failedTurnOfferInput,
  finishedTurnOfferInput,
  heimdallApprovalOfferInput,
  heimdallEscalationOfferInput,
  heimdallTerminalOfferInput,
  loopOfferInput,
  milestoneOfferInput
} from './avatar-offer-inputs'
import { automationRunOutcome } from './avatar-started-work'

const NOTICE: NotificationDispatchRequest = { source: 'agent-task-complete', notificationId: 'n1' }
const WATCHER = { watcherId: 'w1', entryId: 'esc1', repoId: 'repo1', worktreeId: 'wt1' }
const TEXT = { title: 'Title', body: 'Body' }

type Row = {
  site: string
  input: InboxItemInput
  expected: Pick<InboxItemInput, 'kind' | 'blocked' | 'floor' | 'informational' | 'holdKey'> & {
    channel: string | null
  }
}

const ROWS: Row[] = [
  {
    site: 'liaison decision passed to you',
    input: decisionOfferInput({
      workstreamId: 'ws1',
      worktreeId: 'folder:home',
      decision: {
        id: 'dec1',
        floor: 'scope-change',
        source: { kind: 'orchestrator', workerSessionId: null, requestId: null }
      },
      question: 'Q?',
      canMove: true
    }),
    expected: {
      kind: 'workstream-decision',
      blocked: false,
      floor: 'scope-change',
      informational: false,
      holdKey: 'wsdec:ws1:dec1',
      channel: 'workstream-decision'
    }
  },
  {
    site: 'worker escalation',
    input: escalationOfferInput({
      askId: 'ask1',
      workstreamId: 'ws1',
      worktreeId: 'folder:home',
      question: 'Q?',
      floor: 'irreversible',
      notice: NOTICE
    }),
    expected: {
      kind: 'workstream-escalation',
      blocked: true,
      floor: 'irreversible',
      informational: false,
      holdKey: 'wsesc:ask1',
      channel: 'delivery-service'
    }
  },
  {
    site: 'workstream milestone',
    input: milestoneOfferInput({
      workstreamId: 'ws1',
      worktreeId: 'folder:home',
      text: 'Shipped',
      at: 5
    }),
    expected: {
      kind: 'finished',
      blocked: false,
      floor: null,
      informational: true,
      holdKey: 'wsmile:ws1:5',
      channel: null
    }
  },
  {
    site: 'Heimdall approval',
    input: heimdallApprovalOfferInput(WATCHER, TEXT, NOTICE),
    expected: {
      kind: 'heimdall-approval',
      blocked: true,
      floor: 'approval',
      informational: false,
      holdKey: 'heimdall:w1:esc1',
      channel: 'native'
    }
  },
  {
    site: 'Heimdall owner escalation',
    input: heimdallEscalationOfferInput(WATCHER, 'Owner gave up'),
    expected: {
      kind: 'heimdall-escalation',
      blocked: true,
      floor: null,
      informational: false,
      holdKey: 'heimdall:w1:esc1',
      channel: 'delivery-service'
    }
  },
  ...(['finished', 'failed'] as const).map((outcome): Row => ({
    site: `Heimdall terminal state ${outcome}`,
    input: heimdallTerminalOfferInput({ ...WATCHER, entryId: 'term1' }, outcome, TEXT),
    expected: {
      kind: outcome,
      blocked: false,
      floor: null,
      informational: true,
      holdKey: 'heimdall:w1:term1',
      channel: null
    }
  })),
  ...(
    [
      ['needs-you', 'loop-needs-you', true],
      ['paused', 'loop-paused', true],
      ['cap-reached', 'loop-cap', true],
      ['completed', 'finished', false]
    ] as const
  ).map(([event, kind, blocked]): Row => ({
    site: `loop ${event}`,
    input: loopOfferInput({ id: 'loop1', worktreeId: 'wt1' }, event, TEXT, NOTICE),
    expected: {
      kind,
      blocked,
      floor: null,
      informational: !blocked,
      holdKey: `loop:loop1:${event}`,
      channel: blocked ? 'native' : null
    }
  })),
  {
    site: 'agent ask',
    input: askOfferInput({
      hostId: 'local',
      askId: 'ask_9',
      spec: { questions: [{ id: 'q', type: 'text', question: 'Which?', header: 'H' }] },
      worktreeId: 'wt1',
      paneKey: 'tab:leaf'
    }),
    expected: {
      kind: 'ask',
      blocked: true,
      floor: null,
      informational: false,
      holdKey: 'ask:local:ask_9',
      channel: 'delivery-service'
    }
  },
  {
    site: 'failed turn of an avatar-started session',
    input: failedTurnOfferInput({ sessionId: 's1', turnId: 't1', workspaceId: 'wt1' }),
    expected: {
      kind: 'failed',
      blocked: false,
      floor: null,
      informational: true,
      holdKey: 'session:s1:t1',
      channel: null
    }
  },
  {
    site: 'avatar-started automation failed',
    input: automationRunOfferInput({
      runId: 'run1',
      automationId: 'auto1',
      title: 'Nightly',
      workspaceId: 'wt1',
      failed: true,
      error: 'boom'
    }),
    expected: {
      kind: 'failed',
      blocked: true,
      floor: null,
      informational: false,
      holdKey: 'automation:run1',
      channel: 'delivery-service'
    }
  },
  {
    site: 'avatar-started automation finished',
    input: automationRunOfferInput({
      runId: 'run2',
      automationId: 'auto1',
      title: 'Nightly',
      workspaceId: null,
      failed: false,
      error: null
    }),
    expected: {
      kind: 'finished',
      blocked: false,
      floor: null,
      informational: true,
      holdKey: 'automation:run2',
      channel: null
    }
  },
  ...([true, false] as const).map((failed): Row => ({
    site: `automation run that ended by itself, ${failed ? 'failed' : 'finished'}`,
    input: automationRunUpdateInput({
      runId: 'run3',
      automationId: 'auto2',
      title: 'Weekly',
      workspaceId: 'wt1',
      failed,
      error: failed ? 'boom' : null
    }),
    expected: {
      kind: failed ? 'failed' : 'finished',
      blocked: false,
      floor: null,
      informational: true,
      holdKey: 'automation:run3',
      channel: null
    }
  }))
]

describe('offer site mapping', () => {
  it.each(ROWS)('$site', ({ input, expected }) => {
    expect({
      kind: input.kind,
      blocked: input.blocked,
      floor: input.floor,
      informational: input.informational,
      holdKey: input.holdKey,
      channel: input.directNotice?.channel ?? null
    }).toEqual(expected)
  })

  it('gives every held kind a notice that notifies, and only informational rows none', () => {
    for (const { input } of ROWS) {
      expect(input.directNotice === null).toBe(input.informational)
    }
  })

  it('gives every site a title and an origin path', () => {
    for (const { input } of ROWS) {
      expect(input.title).toBeTruthy()
      expect(input.origin).toBeDefined()
    }
  })

  describe('what a row prints without extra lookups', () => {
    afterEach(() => {
      setWorkspaceLabelReader(null)
    })

    it('names the project, workspace and loop, and offers the loop its choices', () => {
      setWorkspaceLabelReader((id) =>
        id === 'wt1'
          ? { projectLabel: 'quirky', workspaceLabel: 'invoice-rounding', workspaceKind: 'git' }
          : null
      )
      const input = loopOfferInput(
        { id: 'loop1', worktreeId: 'wt1', name: 'docs-sweep' },
        'cap-reached',
        TEXT,
        NOTICE
      )

      expect(input.origin).toMatchObject({
        projectLabel: 'quirky',
        workspaceLabel: 'invoice-rounding',
        workspaceKind: 'git',
        worktreeId: 'wt1',
        loopLabel: 'docs-sweep'
      })
      expect(input.answerOptions?.map((option) => option.id)).toEqual(['raise', 'stop'])
    })

    it('offers no resume for a paused loop that waits for a decision', () => {
      const offered = (subject: Partial<Parameters<typeof loopOfferInput>[0]>) =>
        loopOfferInput(
          { id: 'loop1', worktreeId: 'wt1', ...subject },
          'paused',
          TEXT,
          NOTICE
        ).answerOptions?.map(({ id }) => id)
      expect(offered({ waitsForDecision: true })).toEqual(['stop'])
      expect(offered({})).toEqual(['resume', 'stop'])
    })

    it('lets a single-choice ask be answered in the row, and a multi-part ask not', () => {
      const ask = (questions: AskSpec['questions']) =>
        askOfferInput({
          hostId: 'local',
          askId: 'ask_1',
          spec: { questions },
          worktreeId: null,
          paneKey: null
        })
      const select = {
        id: 'q1',
        type: 'select' as const,
        question: 'Which region?',
        options: [
          { value: 'eu', label: 'Europe' },
          { value: 'us', label: 'US' }
        ],
        default: 'eu'
      }

      expect(ask([select]).answerOptions).toEqual([
        { id: 'eu', label: 'Europe', recommended: true },
        { id: 'us', label: 'US' }
      ])
      expect(ask([select, { ...select, id: 'q2' }]).answerOptions).toBeUndefined()
      expect(ask([select, { ...select, id: 'q2' }]).title).toBe('Which region? (+1 more)')
    })
  })

  it('keeps the text and source fields a native notice needs, and caps the verbatim text', () => {
    const approval = heimdallApprovalOfferInput(WATCHER, TEXT, NOTICE)
    expect(approval.directNotice?.request).toMatchObject({ ...NOTICE, ...TEXT })
    const long = 'x'.repeat(AVATAR_ORIGINAL_TEXT_MAX + 10)
    const capped = heimdallEscalationOfferInput(WATCHER, long).originalText
    expect(capped.length).toBeLessThanOrEqual(AVATAR_ORIGINAL_TEXT_MAX)
    expect(capped).toMatch(/\n\n… 1\d\d more characters aren't shown here\./)
  })

  it('formats every hold key so it parses back', () => {
    const keys: ParsedHoldKey[] = [
      { kind: 'ask', hostId: 'runtime:env-1', askId: 'ask_1' },
      { kind: 'workstream-decision', workstreamId: 'ws1', decisionId: 'dec_1' },
      { kind: 'workstream-escalation', askId: 'ask_2' },
      { kind: 'heimdall', watcherId: 'w1', entryId: 'approval:w1:x' },
      { kind: 'loop', loopId: 'loop1', event: 'cap-reached' },
      { kind: 'session', sessionId: 'claude_1', turnId: 'turn:1' },
      { kind: 'automation', runId: 'run1' }
    ]
    for (const key of keys) {
      expect(parseHoldKey(holdKeyOf(key))).toEqual(key)
    }
  })
})

describe('a terminal agent report in Updates', () => {
  const terminal = {
    terminalHandle: 'term-digest',
    paneKey: 'tab:11111111-1111-4111-8111-111111111111',
    workspaceId: 'folder:workday-digest-service',
    turnId: 'process-one-report-1'
  }

  // "It doesn't say which agent or which job ... there was no report at all, just Done and Go to source."
  it('names the agent and the report instead of "An agent has a report ready"', () => {
    const report =
      '**Done.** WRK2-13: Pin a change so it stays at the top of the digest is in.\n\n- Service: pins survive a restart\n- Web page: a pin button on each change'
    const input = finishedTurnOfferInput({
      ...terminal,
      agentType: 'claude',
      lastAssistantMessage: `\n${report}\n`
    })

    expect(input.title).toBe(
      'Claude: Done. WRK2-13: Pin a change so it stays at the top of the digest is in.'
    )
    expect(input.context).toBe(report)
    expect(input.originalText).toContain('Terminal term-digest finished a turn.')
    expect(input.originalText).toContain(report)
  })

  it('still names the agent when the terminal left no report text', () => {
    const input = finishedTurnOfferInput({ ...terminal, agentType: 'pi' })

    expect(input.title).toBe('Pi has a report ready')
    expect(input.context).toBeUndefined()
  })
})

describe('which asks become an ask item', () => {
  it.each([
    ['an agent ask', 'req-123', true],
    ['an approval', 'approval-destructive-1', false],
    ['an avatar floor hold', 'avatar-floor-abc', false]
  ])('%s', (_name, requestId, offerable) => {
    expect(isOfferableAskRequestId(requestId)).toBe(offerable)
  })
})

describe('how an ended automation run reads to the avatar', () => {
  it.each([
    ['completed', 'finished'],
    ['dispatch_failed', 'failed'],
    ['skipped_unavailable', 'failed'],
    ['skipped_needs_interactive_auth', 'failed'],
    ['skipped_precheck', null],
    ['skipped_missed', null]
  ] as const)('%s', (status, outcome) => {
    expect(automationRunOutcome(status)).toBe(outcome)
  })
})

describe('resolving loop items on a state change', () => {
  it('resolves what the loop left, and nothing while its state holds', () => {
    const resolved: string[] = []
    const onChange = createLoopItemResolver((holdKey) => resolved.push(holdKey))

    onChange({ id: 'l1', state: 'needs-you' })
    expect(resolved).toEqual(['loop:l1:paused', 'loop:l1:cap-reached'])
    resolved.length = 0
    onChange({ id: 'l1', state: 'needs-you' })
    expect(resolved).toEqual([])
    onChange({ id: 'l1', state: 'running' })
    expect(resolved).toEqual(['loop:l1:needs-you', 'loop:l1:paused', 'loop:l1:cap-reached'])
  })
})
