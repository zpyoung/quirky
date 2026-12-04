import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import { estimateHandoffTokens } from '../../../shared/handoff-token-estimate'
import { buildHarnessHandoff, type HarnessHandoffInput } from './handoff-builder'
import { buildPendingHarnessHandoff } from './harness-switch-handoff-delivery'

const TRANSCRIPT_PATH = '/state/chat-scratch/abc/handoffs/switch-1.md'
const LABELS: Record<string, string> = { claude: 'Claude', codex: 'Codex', pi: 'Pi' }

let sequence = 0

function item(
  itemId: string,
  body: AgentJournalItemBody,
  linkage: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem {
  sequence += 1
  return { itemId, revision: 1, sequence, observedAt: sequence, body, ...linkage }
}

function user(itemId: string, text: string): AgentJournalRenderItem {
  return item(itemId, { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] })
}

function assistant(
  itemId: string,
  text: string,
  linkage: Partial<AgentJournalRenderItem> = {}
): AgentJournalRenderItem {
  return item(
    itemId,
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
    linkage
  )
}

function turnRecord(itemId: string, userItemId: string): AgentJournalRenderItem {
  return item(itemId, {
    kind: 'turn',
    turnId: `provider-${itemId}`,
    state: 'completed',
    userItemId
  })
}

function toolCall(
  itemId: string,
  name: string,
  input: unknown,
  callId: string
): AgentJournalRenderItem {
  return item(itemId, { kind: 'tool-call', name, input, callId, state: 'completed' })
}

function switchItem(itemId: string, fromAgent: string, toAgent: string): AgentJournalRenderItem {
  return item(itemId, {
    kind: 'switch',
    fromAgent,
    toAgent,
    fromSegmentId: 'seg-from',
    toSegmentId: 'seg-to',
    resumed: false,
    permission: null,
    handoff: { state: 'pending' },
    origin: 'switch'
  })
}

/** One complete turn: the user's message, its turn record, and the agent's reply. */
function exchange(index: number, reply = `reply ${index}`): AgentJournalRenderItem[] {
  return [
    user(`u${index}`, `question ${index}`),
    turnRecord(`turn-${index}`, `u${index}`),
    assistant(`a${index}`, reply)
  ]
}

function longExchanges(count: number): AgentJournalRenderItem[] {
  return Array.from({ length: count }, (_, index) =>
    exchange(index + 1, `${'detail '.repeat(40)}(${index + 1})`)
  ).flat()
}

function input(
  items: readonly AgentJournalRenderItem[],
  overrides: Partial<HarnessHandoffInput> = {}
): HarnessHandoffInput {
  return {
    items,
    kind: 'full',
    sinceItemId: null,
    untilItemId: null,
    budgetTokens: 1_000_000,
    pinned: { approvedPlan: null, openTodos: [], planDraft: null, carriedPrompts: [] },
    agentLabel: (agent) => LABELS[agent] ?? agent,
    attachmentPath: (block) => block.path ?? null,
    transcriptPath: TRANSCRIPT_PATH,
    ...overrides
  }
}

describe('buildHarnessHandoff', () => {
  describe('pinned items and transcript order', () => {
    it('opens with the agreed plan and open todos, then the transcript with one line per tool call', () => {
      const items = [
        user('u1', 'the retry loop gives up after one attempt on 503s'),
        turnRecord('turn-1', 'u1'),
        assistant('a1', 'Found it: shouldRetry only checks 429...'),
        toolCall('t1', 'Edit', { file_path: 'src/main/net/fetch-retry.ts' }, 'call-edit'),
        item('changes-1', {
          kind: 'turn-changes',
          turnId: 'provider-turn-1',
          source: 'edit-tools',
          files: [
            { path: 'src/main/net/fetch-retry.ts', status: 'modified', added: 14, removed: 3 }
          ]
        }),
        toolCall('t2', 'Bash', { command: 'pnpm vitest fetch-retry' }, 'call-test'),
        item('result-1', {
          kind: 'test-result',
          callId: 'call-test',
          command: 'pnpm vitest fetch-retry',
          state: 'passed',
          passed: 4
        }),
        item('u2', {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'image-ref', path: '/attachments/503-trace.png' }]
        })
      ]

      const handoff = buildHarnessHandoff(
        input(items, {
          pinned: {
            approvedPlan: '1. Treat 502/503/504 as retryable\n2. Jittered exponential backoff',
            openTodos: ['Tests for the retry path'],
            planDraft: null,
            carriedPrompts: []
          }
        })
      )

      expect(handoff.text).toBe(
        [
          'Agreed plan (approved):',
          '  1. Treat 502/503/504 as retryable',
          '  2. Jittered exponential backoff',
          '',
          'Open todos (agreed):',
          '  - Tests for the retry path',
          '',
          'User: the retry loop gives up after one attempt on 503s',
          'Assistant: Found it: shouldRetry only checks 429...',
          '  [tool] Edited src/main/net/fetch-retry.ts (+14 -3)',
          '  [tool] Ran pnpm vitest fetch-retry: 4 passed',
          'User: [image: /attachments/503-trace.png]'
        ].join('\n')
      )
      expect(handoff.fullTranscript).toBe(handoff.text)
      expect(handoff.trimmed).toBe(false)
      expect(handoff.tokens).toBe(estimateHandoffTokens(handoff.text))
    })

    it('never carries thinking, raw tool output or provider metadata', () => {
      const items = [
        user('u1', 'run it'),
        turnRecord('turn-1', 'u1'),
        item('r1', {
          kind: 'message',
          role: 'reasoning',
          blocks: [{ type: 'text', text: 'SECRET THINKING' }]
        }),
        item('t1', {
          kind: 'tool-call',
          name: 'Bash',
          input: { command: 'ls' },
          callId: 'c1',
          state: 'completed',
          output: { head: 'RAW OUTPUT', byteLength: 10, digest: 'x', truncated: false }
        }),
        item('s1', {
          kind: 'status',
          text: 'PROVIDER STATUS',
          providerFrame: {
            provider: 'codex',
            kind: 'frame',
            payload: { head: 'FRAME', byteLength: 5, digest: 'y', truncated: false }
          }
        }),
        assistant('a1', 'done')
      ]

      const { text } = buildHarnessHandoff(input(items))

      expect(text).not.toContain('SECRET THINKING')
      expect(text).not.toContain('RAW OUTPUT')
      expect(text).not.toContain('PROVIDER STATUS')
      expect(text).not.toContain('FRAME')
      expect(text).toContain('[tool] Ran ls')
    })

    it('pins an unapproved plan draft as not yet approved, after the agreed items', () => {
      const { text } = buildHarnessHandoff(
        input(exchange(1), {
          pinned: {
            approvedPlan: null,
            openTodos: [],
            planDraft: '1. Rewrite the retry loop',
            carriedPrompts: []
          }
        })
      )

      expect(
        text.startsWith('Plan draft (not yet approved):\n  1. Rewrite the retry loop\n\n')
      ).toBe(true)
      expect(text).not.toContain('Agreed plan')
    })

    it('restates a pending approval and a pending question under the agent that raised them', () => {
      const { text } = buildHarnessHandoff(
        input(exchange(1), {
          pinned: {
            approvedPlan: null,
            openTodos: [],
            planDraft: null,
            carriedPrompts: [
              { kind: 'approval', fromAgent: 'claude', text: 'run rm -rf build && pnpm build' },
              {
                kind: 'question',
                fromAgent: 'claude',
                text: 'Keep the old retry limit of 3, or raise it to 5?'
              }
            ]
          }
        })
      )

      expect(text).toContain(
        'Pending: Claude was waiting for your OK to run rm -rf build && pnpm build'
      )
      expect(text).toContain(
        'Pending: Claude asked you, and the question is still open: Keep the old retry limit of 3, or raise it to 5?'
      )
      expect(text.indexOf('Pending: Claude was waiting')).toBeLessThan(text.indexOf('User:'))
    })

    it('has no pinned section when nothing is pinned', () => {
      expect(buildHarnessHandoff(input(exchange(1))).text).toBe(
        'User: question 1\nAssistant: reply 1'
      )
    })
  })

  describe('speakers and switch markers', () => {
    it('labels assistant text by the segment that produced it and marks each switch', () => {
      const items = [
        ...exchange(1, 'from claude'),
        switchItem('sw-1', 'claude', 'codex'),
        ...exchange(2, 'from codex'),
        switchItem('sw-2', 'codex', 'claude')
      ]

      const { text } = buildHarnessHandoff(input(items))

      expect(text).toBe(
        [
          'User: question 1',
          'Claude: from claude',
          '— switched Claude → Codex —',
          'User: question 2',
          'Codex: from codex',
          '— switched Codex → Claude —'
        ].join('\n')
      )
    })

    it('keeps the earlier speaker label on a catch-up that starts inside a later segment', () => {
      const items = [
        ...exchange(1, 'from claude'),
        switchItem('sw-1', 'claude', 'codex'),
        ...exchange(2, 'from codex')
      ]

      const { text } = buildHarnessHandoff(input(items, { kind: 'catch-up', sinceItemId: 'sw-1' }))

      expect(text).toBe('User: question 2\nCodex: from codex')
    })
  })

  describe('root-agent rows only', () => {
    it('leaves out subagent rows and background-task blocks', () => {
      const items = [
        user('u1', 'audit the call sites'),
        turnRecord('turn-1', 'u1'),
        assistant('sub-a', 'SUBAGENT SAYS', { agentId: 'agent-7', producerKind: 'agent' }),
        item(
          'sub-t',
          { kind: 'tool-call', name: 'Bash', input: { command: 'rg SUB' }, state: 'completed' },
          { agentId: 'agent-7', producerKind: 'agent' }
        ),
        item('bg', {
          kind: 'message',
          role: 'tool',
          blocks: [
            {
              type: 'background-task',
              taskId: 'task-1',
              kind: 'command',
              label: 'pnpm vitest --watch',
              state: 'working'
            }
          ]
        }),
        assistant('a1', 'audited')
      ]

      const handoff = buildHarnessHandoff(input(items))

      expect(handoff.text).toBe('User: audit the call sites\nAssistant: audited')
      expect(handoff.turnsTotal).toBe(1)
    })
  })

  describe('attachments', () => {
    it('writes an image as its path through the callback', () => {
      const items = [
        item('u1', {
          kind: 'message',
          role: 'user',
          blocks: [
            { type: 'text', text: 'see this' },
            { type: 'image-ref', path: '/tmp/original.png' }
          ]
        })
      ]

      const { text } = buildHarnessHandoff(
        input(items, { attachmentPath: (block) => `/attachments/${block.path?.split('/').pop()}` })
      )

      expect(text).toBe('User: see this\n  [image: /attachments/original.png]')
    })
  })

  describe('tool lines', () => {
    it('adds a failed count after the passed count', () => {
      const items = [
        ...exchange(1),
        toolCall('t1', 'Bash', { command: 'pnpm test' }, 'call-1'),
        item('result-1', {
          kind: 'test-result',
          callId: 'call-1',
          command: 'pnpm test',
          state: 'failed',
          passed: 10,
          failed: 2
        })
      ]

      expect(buildHarnessHandoff(input(items)).text).toContain(
        '  [tool] Ran pnpm test: 10 passed, 2 failed'
      )
    })

    it('gives no test counts while the run is still going, and none for another call', () => {
      const items = [
        ...exchange(1),
        toolCall('t1', 'Bash', { command: 'pnpm test' }, 'call-1'),
        item('result-1', {
          kind: 'test-result',
          callId: 'call-1',
          command: 'pnpm test',
          state: 'running'
        }),
        toolCall('t2', 'Bash', { command: 'pnpm lint' }, 'call-2')
      ]

      const { text } = buildHarnessHandoff(input(items))

      expect(text).toContain('  [tool] Ran pnpm test\n')
      expect(text.endsWith('  [tool] Ran pnpm lint')).toBe(true)
    })

    it('counts an edit only from the same turn, and only on the last edit of that file', () => {
      const items = [
        user('u1', 'first'),
        turnRecord('turn-1', 'u1'),
        toolCall('e1', 'Edit', { file_path: 'src/a.ts' }, 'c1'),
        toolCall('e2', 'Edit', { file_path: 'src/a.ts' }, 'c2'),
        item('changes-1', {
          kind: 'turn-changes',
          turnId: 'provider-turn-1',
          source: 'edit-tools',
          files: [{ path: 'src/a.ts', status: 'modified', added: 5, removed: 1 }]
        }),
        user('u2', 'second'),
        turnRecord('turn-2', 'u2'),
        toolCall('e3', 'Edit', { file_path: 'src/a.ts' }, 'c3')
      ]

      const { text } = buildHarnessHandoff(input(items))

      expect(text).toBe(
        [
          'User: first',
          '  [tool] Edited src/a.ts',
          '  [tool] Edited src/a.ts (+5 -1)',
          'User: second',
          '  [tool] Edited src/a.ts'
        ].join('\n')
      )
    })

    it('skips task-list calls, which travel as pinned todos', () => {
      const items = [
        ...exchange(1),
        toolCall('t1', 'TodoWrite', { todos: [{ content: 'x', status: 'pending' }] }, 'c1')
      ]

      expect(buildHarnessHandoff(input(items)).text).not.toContain('TodoWrite')
    })
  })

  describe('ranges', () => {
    it('includes only items after sinceItemId on a catch-up', () => {
      const items = [...exchange(1), ...exchange(2), ...exchange(3)]

      const handoff = buildHarnessHandoff(input(items, { kind: 'catch-up', sinceItemId: 'a1' }))

      expect(handoff.text).toBe(
        'User: question 2\nAssistant: reply 2\nUser: question 3\nAssistant: reply 3'
      )
      expect(handoff.turnsTotal).toBe(2)
      expect(handoff.turnsIncluded).toBe(2)
    })

    it('ignores sinceItemId on a full handoff', () => {
      const items = [...exchange(1), ...exchange(2)]

      const handoff = buildHarnessHandoff(input(items, { kind: 'full', sinceItemId: 'a1' }))

      expect(handoff.turnsTotal).toBe(2)
    })

    it('cuts the transcript after untilItemId, inclusive', () => {
      const items = [...exchange(1), ...exchange(2), ...exchange(3)]

      const handoff = buildHarnessHandoff(input(items, { untilItemId: 'a2' }))

      expect(handoff.text).toBe(
        'User: question 1\nAssistant: reply 1\nUser: question 2\nAssistant: reply 2'
      )
      expect(handoff.turnsTotal).toBe(2)
    })

    it('ignores test results after untilItemId', () => {
      const items = [
        ...exchange(1),
        toolCall('t1', 'Bash', { command: 'pnpm test' }, 'call-1'),
        user('u2', 'later'),
        item('result-1', {
          kind: 'test-result',
          callId: 'call-1',
          command: 'pnpm test',
          state: 'passed',
          passed: 9
        })
      ]

      const { text } = buildHarnessHandoff(input(items, { untilItemId: 't1' }))

      expect(text.endsWith('  [tool] Ran pnpm test')).toBe(true)
    })

    it('does not let an excluded later edit suppress the count on an included edit', () => {
      const items = [
        user('u1', 'go'),
        turnRecord('turn-1', 'u1'),
        toolCall('e1', 'Edit', { file_path: 'src/a.ts' }, 'c1'),
        item('changes-1', {
          kind: 'turn-changes',
          turnId: 'provider-turn-1',
          source: 'edit-tools',
          files: [{ path: 'src/a.ts', status: 'modified', added: 2, removed: 1 }]
        }),
        toolCall('e2', 'Edit', { file_path: 'src/a.ts' }, 'c2')
      ]

      const { text } = buildHarnessHandoff(input(items, { untilItemId: 'changes-1' }))

      expect(text).toBe('User: go\n  [tool] Edited src/a.ts (+2 -1)')
    })

    it('combines a catch-up start with an until cut', () => {
      const items = [...exchange(1), ...exchange(2), ...exchange(3)]

      const handoff = buildHarnessHandoff(
        input(items, { kind: 'catch-up', sinceItemId: 'a1', untilItemId: 'u3' })
      )

      expect(handoff.text).toBe('User: question 2\nAssistant: reply 2\nUser: question 3')
    })
  })

  describe('budget', () => {
    it('keeps the first message and the newest turns verbatim when the transcript is too long', () => {
      const items = longExchanges(212)
      const full = buildHarnessHandoff(input(items))
      expect(full.trimmed).toBe(false)
      expect(full.turnsTotal).toBe(212)

      const turnText = (index: number): string =>
        `User: question ${index}\nAssistant: ${'detail '.repeat(40)}(${index})`
      const expectedAt = (recent: number): string =>
        [
          'User: question 1',
          `[${211 - recent} earlier turns omitted. Full transcript: ${TRANSCRIPT_PATH}]`,
          ...Array.from({ length: recent }, (_, offset) => turnText(212 - recent + 1 + offset))
        ].join('\n')
      const budgetTokens = estimateHandoffTokens(expectedAt(60))
      expect(estimateHandoffTokens(expectedAt(61))).toBeGreaterThan(budgetTokens)

      const handoff = buildHarnessHandoff(input(items, { budgetTokens }))

      expect(handoff.trimmed).toBe(true)
      expect(handoff.turnsTotal).toBe(212)
      expect(handoff.turnsIncluded).toBe(61)
      expect(handoff.text).toBe(expectedAt(60))
      expect(handoff.text).toContain(
        `[151 earlier turns omitted. Full transcript: ${TRANSCRIPT_PATH}]`
      )
      expect(handoff.tokens).toBe(estimateHandoffTokens(handoff.text))
      expect(handoff.tokens).toBeLessThanOrEqual(budgetTokens)
      expect(handoff.fullTranscript).toBe(full.text)
    })

    it('keeps the pinned section ahead of the first message when it trims', () => {
      const items = longExchanges(30)
      const pinned = {
        approvedPlan: '1. Do the thing',
        openTodos: ['Write tests'],
        planDraft: null,
        carriedPrompts: []
      }

      const handoff = buildHarnessHandoff(input(items, { pinned, budgetTokens: 400 }))

      expect(handoff.trimmed).toBe(true)
      expect(handoff.text.startsWith('Agreed plan (approved):\n  1. Do the thing')).toBe(true)
      expect(handoff.text).toContain('Open todos (agreed):\n  - Write tests\n\nUser: question 1\n[')
      expect(handoff.fullTranscript).toContain('User: question 30')
    })

    it('counts turns in the catch-up range, not in the whole chat', () => {
      const items = longExchanges(40)

      const handoff = buildHarnessHandoff(
        input(items, { kind: 'catch-up', sinceItemId: 'a30', budgetTokens: 1_000_000 })
      )

      expect(handoff.turnsTotal).toBe(10)
      expect(handoff.turnsIncluded).toBe(10)
      expect(handoff.text.startsWith('User: question 31')).toBe(true)
    })

    it('keeps only the first message and the marker when nothing else fits', () => {
      const handoff = buildHarnessHandoff(input(longExchanges(5), { budgetTokens: 1 }))

      expect(handoff.trimmed).toBe(true)
      expect(handoff.turnsIncluded).toBe(1)
      expect(handoff.text).toBe(
        `User: question 1\n[4 earlier turns omitted. Full transcript: ${TRANSCRIPT_PATH}]`
      )
    })

    it('keeps the newest turn when it fits after a long first reply', () => {
      const items = [
        user('u1', 'first'),
        assistant('a1', 'detail '.repeat(1000)),
        user('u2', 'latest question'),
        assistant('a2', 'latest answer')
      ]

      const handoff = buildHarnessHandoff(input(items, { budgetTokens: 100 }))

      expect(handoff.trimmed).toBe(true)
      expect(handoff.turnsIncluded).toBe(2)
      expect(handoff.text).toBe(
        [
          'User: first',
          `[rest of the first turn omitted. Full transcript: ${TRANSCRIPT_PATH}]`,
          'User: latest question',
          'Assistant: latest answer'
        ].join('\n')
      )
      expect(handoff.tokens).toBeLessThanOrEqual(100)
    })

    it('does not trim a transcript whose every turn fits', () => {
      const items = [...exchange(1), ...exchange(2)]
      const tokens = buildHarnessHandoff(input(items)).tokens

      const handoff = buildHarnessHandoff(input(items, { budgetTokens: tokens }))

      expect(handoff.trimmed).toBe(false)
      expect(handoff.turnsIncluded).toBe(2)
      expect(handoff.text).not.toContain('omitted')
    })

    it('trims a single over-budget turn down to the first message and the marker', () => {
      const items = [
        user('u1', 'hello'),
        turnRecord('turn-1', 'u1'),
        assistant('a1', 'detail '.repeat(500))
      ]

      const handoff = buildHarnessHandoff(input(items, { budgetTokens: 100 }))

      expect(handoff.trimmed).toBe(true)
      expect(handoff.text).not.toContain('detail')
      expect(handoff.text).toBe(
        `User: hello\n[rest of the first turn omitted. Full transcript: ${TRANSCRIPT_PATH}]`
      )
      expect(handoff.tokens).toBeLessThanOrEqual(100)
      expect(handoff.fullTranscript).toContain('detail')
    })

    it('keeps an oversized first message whole and still reports trimmed', () => {
      const big = 'x'.repeat(2000)
      const handoff = buildHarnessHandoff(
        input([user('u1', big), assistant('a1', 'ok'), ...exchange(2)], { budgetTokens: 50 })
      )

      expect(handoff.trimmed).toBe(true)
      expect(handoff.text.startsWith(`User: ${big}\n[`)).toBe(true)
      expect(handoff.text).not.toContain('question 2')
    })

    it('keeps a reply written while a later message waited with the turn that produced it', () => {
      const items = [
        user('u1', 'first'),
        turnRecord('t1', 'u1'),
        assistant('a1', 'detail '.repeat(500)),
        user('u2', 'second'),
        assistant('a1tail', 'tail '.repeat(500)),
        turnRecord('t2', 'u2'),
        assistant('a2', 'second answer'),
        user('u3', 'third'),
        turnRecord('t3', 'u3'),
        assistant('a3', 'third answer')
      ]

      const full = buildHarnessHandoff(input(items))
      expect(full.turnsTotal).toBe(3)

      const handoff = buildHarnessHandoff(input(items, { budgetTokens: 100 }))

      expect(handoff.trimmed).toBe(true)
      expect(handoff.turnsTotal).toBe(3)
      expect(handoff.turnsIncluded).toBe(3)
      expect(handoff.text).toBe(
        [
          'User: first',
          `[rest of the first turn omitted. Full transcript: ${TRANSCRIPT_PATH}]`,
          'User: second',
          'Assistant: second answer',
          'User: third',
          'Assistant: third answer'
        ].join('\n')
      )
      expect(handoff.text).not.toContain('tail tail')
    })

    it('treats rows before the first user message as a leading turn', () => {
      const items = [assistant('a0', 'earlier reply'), ...exchange(1)]

      expect(buildHarnessHandoff(input(items)).turnsTotal).toBe(2)
    })

    it('reports an untrimmed handoff when it fits exactly', () => {
      const items = [...exchange(1), ...exchange(2), ...exchange(3)]
      const tokens = buildHarnessHandoff(input(items)).tokens

      const handoff = buildHarnessHandoff(input(items, { budgetTokens: tokens }))

      expect(handoff.trimmed).toBe(false)
    })
  })
  describe('consult items', () => {
    function peerCard(itemId: string, reply: string | null): AgentJournalRenderItem {
      return item(itemId, {
        kind: 'peer-card',
        consultId: 'consult-1',
        peerSessionId: 'peer-session',
        peer: {
          name: 'neon',
          agent: 'codex',
          model: 'gpt-5',
          effort: null,
          color: 'peer-1',
          harnessVersion: null
        },
        askedBy: 'lead',
        brief: 'does the renew hold the lock?',
        debate: null,
        state: reply === null ? 'running' : 'replied',
        activity: null,
        reply,
        failure: null,
        usage: null,
        modelChangedFrom: null,
        startedAt: 1,
        finishedAt: reply === null ? null : 2
      })
    }

    it('attributes a peer reply to the peer, skips running cards and debate rounds, and keeps other rows unchanged (SC-38)', () => {
      const plain = [...exchange(1)]
      const items = [
        ...plain,
        peerCard('card-1', 'The renew holds the lock throughout.'),
        peerCard('card-2', null),
        item('round-1', {
          kind: 'debate-round',
          debateId: 'debate-1',
          peerName: 'neon',
          topic: 'locks',
          round: 1,
          rounds: 3,
          state: 'running',
          summaryItemId: null,
          decision: { state: 'available', decisionId: null, reason: null }
        })
      ]

      const handoff = buildHarnessHandoff(input(items))

      expect(handoff.text).toBe(
        `${buildHarnessHandoff(input(plain)).text}\nneon (peer) replied: The renew holds the lock throughout.`
      )
    })

    it('pins unresolved open points after the other pinned items (SC-38)', () => {
      const handoff = buildHarnessHandoff(
        input(exchange(1), {
          pinned: {
            approvedPlan: null,
            openTodos: ['Tests'],
            planDraft: null,
            carriedPrompts: [],
            openPoints: ['neon: invalidate on fetch?']
          }
        })
      )

      expect(
        handoff.text.startsWith(
          'Open todos (agreed):\n  - Tests\n\nOpen points (unresolved):\n  - neon: invalidate on fetch?\n\n'
        )
      ).toBe(true)
    })
    it('pins only the open markers still open when a harness switch hands over (SC-38)', () => {
      const point = (itemId: string, text: string, state: 'open' | 'dismissed') =>
        item(itemId, {
          kind: 'open-point',
          openPointId: itemId,
          peerName: 'neon',
          text,
          source: 'lead',
          sourceItemId: null,
          state,
          resolvedAt: null,
          deliveredToLead: false
        })
      const handoff = buildPendingHarnessHandoff({
        items: [
          ...exchange(1),
          point('p1', 'invalidate on fetch?', 'open'),
          point('p2', 'old', 'dismissed')
        ],
        pending: {
          switchItemId: 'switch-1',
          kind: 'full',
          sinceItemId: null,
          untilItemId: null,
          carriedPrompts: [],
          planDraft: null
        },
        agent: 'codex',
        model: undefined,
        transcriptPath: TRANSCRIPT_PATH
      })

      expect(handoff.text).toContain('Open points (unresolved):\n  - neon: invalidate on fetch?')
      expect(handoff.text).not.toContain('old')
    })
  })
})
