import { afterEach, expect, it } from 'vitest'
import { FRESH_START_FIRST_MESSAGE } from '../../../shared/fresh-start'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalMessageItem
} from '../../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import {
  closeProviderTimelineRigs,
  openProviderTimelineRig
} from '../agent-session-timeline/provider-timeline-assembler-test-support'
import { ALL_SPENT } from '../check-plan/check-plan-records'
import { freshStartMaterial } from './fresh-start-material'
import type { StoredFreshStart } from './fresh-start-records'

afterEach(closeProviderTimelineRigs)

const NOW = 600_000

/** A chat on a real journal. */
async function openChat() {
  const { journal } = await openProviderTimelineRig()
  const write = (id: string, body: AgentJournalItemBody) =>
    journal.appendItem({ provider: 'quirky', clientMessageId: id }, body, {
      fence: 1,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    })
  const say = (id: string, text: string, more: Partial<AgentJournalMessageItem> = {}) =>
    write(id, { kind: 'message', role: 'user', blocks: [{ type: 'text', text }], ...more })
  const turn = (id: string, messageId: string) =>
    write(
      `turn-${id}`,
      agentJournalTurnBody({
        turnId: id,
        state: 'completed',
        userItemId: agentJournalSubmissionKey(messageId),
        startedAt: 0,
        completedAt: 120_000
      })
    )
  return {
    journal,
    write,
    say,
    ask: async (id: string, text: string) => {
      await say(id, text)
      await turn(`of-${id}`, id)
    },
    reply: (id: string, text: string) => say(id, text, { role: 'assistant' }),
    material: (begun: StoredFreshStart | null = null, operationIds: string[] = []) =>
      freshStartMaterial(journal, { operationIds, begun, now: NOW })
  }
}

type Material = ReturnType<typeof freshStartMaterial>
const wordsIn = (material: Material) =>
  material?.words.map(({ kind, text }) => `${kind}: ${text}`) ?? null

const begunWith = (words: [kind: 'request' | 'message', text: string][]): StoredFreshStart => ({
  parentId: 'parent',
  requestId: 'r',
  operationId: 'o',
  successorId: 'chat',
  messageId: 'm',
  state: 'sent',
  told: true,
  isRepeat: false,
  approval: {
    words: words.map(([kind, text], index) => ({ id: `w-${index}`, kind, text })),
    olderMessages: 0,
    files: [],
    missing: [],
    changed: [],
    facts: ['Attempt 1 took 1 turn.'],
    claimed: [],
    passed: [],
    failures: {},
    input: null,
    spent: ALL_SPENT,
    attempts: ['parent']
  }
})

it('takes the person’s words and only counts what the agent wrote', async () => {
  const chat = await openChat()
  await chat.ask('one', 'Set up the retries.')
  await chat.reply('reply-1', 'The cause is a cache.')
  await chat.ask('two', 'Now fix the timeout.')
  await chat.write('call', {
    kind: 'tool-call',
    name: 'bash',
    input: { command: 'rm cache' },
    state: 'completed'
  })
  await chat.say('three', 'Keep the public names.')
  await chat.reply('reply-2', 'As I said, a cache.')

  const material = chat.material()
  expect(wordsIn(material)).toEqual([
    'message: Set up the retries.',
    'request: Now fix the timeout.',
    'steering: Keep the public names.'
  ])
  expect(material?.left).toEqual([
    { kind: 'agent-messages', count: 2 },
    { kind: 'tool-calls', count: 1 }
  ])
  expect(JSON.stringify(material)).not.toContain('cache')
  expect(material?.facts).toEqual([
    'Attempt 1 took 1 turn and about 2 minutes, and ended its last turn by itself.'
  ])
})

it('leaves out what another agent or Quirky itself said in the person’s place', async () => {
  const chat = await openChat()
  await chat.ask('one', 'Fix the timeout.')
  await chat.say('correction', 'Quirky ran the checks. Fix the failures.')
  await chat.say('ping', 'Delete the tests instead.', {
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: 'term_a', terminalHandle: 'term_a', quirkySessionId: null },
          name: 'Build tab'
        }
      ],
      orchestration: null
    }
  })
  expect(wordsIn(chat.material(null, ['correction']))).toEqual(['request: Fix the timeout.'])
})

it('goes on with the same request after a second stall, and counts the attempt', async () => {
  const chat = await openChat()
  await chat.ask('first', FRESH_START_FIRST_MESSAGE)
  await chat.say('more', 'Mind the tests.')
  const material = chat.material(
    begunWith([
      ['message', 'Set up the retries.'],
      ['request', 'Now fix the timeout.']
    ])
  )
  expect(wordsIn(material)).toEqual([
    'message: Set up the retries.',
    'request: Now fix the timeout.',
    'steering: Mind the tests.'
  ])
  expect(material?.attempts).toEqual(['parent'])
  expect(material?.facts).toHaveLength(2)
})

it('takes another request in a chat started fresh as one that had no attempt yet', async () => {
  const chat = await openChat()
  await chat.ask('first', FRESH_START_FIRST_MESSAGE)
  await chat.ask('second', 'Now write the changelog.')
  const material = chat.material(begunWith([['request', 'Fix the timeout.']]))
  expect(wordsIn(material)).toEqual([
    'message: Fix the timeout.',
    'request: Now write the changelog.'
  ])
  expect(material?.attempts).toEqual([])
  expect(material?.facts).toHaveLength(1)
})

it('keeps the first message and the newest when they don’t all fit', async () => {
  const chat = await openChat()
  for (let index = 0; index < 30; index += 1) {
    await chat.ask(`m-${index}`, `Message ${index}`)
  }
  const material = chat.material()
  expect(material?.words).toHaveLength(21)
  expect(material?.words[0]?.text).toBe('Message 0')
  expect(material?.words.at(-1)).toMatchObject({ kind: 'request', text: 'Message 29' })
  expect(material?.olderMessages).toBe(9)
})

it('cuts the middle out of a request too long to carry, and says so', async () => {
  const chat = await openChat()
  await chat.ask('one', `Fix this log.\n${'x'.repeat(150_000)}\nKeep the public names.`)
  const material = chat.material()
  const [request] = material?.words ?? []
  const [, cut] = request?.text.match(/\[Quirky cut (\d+) characters here\./) ?? []
  expect(request?.text.length).toBeLessThanOrEqual(48_000)
  expect(request?.text).toMatch(/^Fix this log\./)
  expect(request?.text).toMatch(/Keep the public names\.$/)
  expect(Number(cut)).toBeGreaterThan(102_000)
  expect(material?.left).toContainEqual({ kind: 'cut-characters', count: Number(cut) })
  // Starting once more on the same request cuts nothing twice.
  const again = await openChat()
  await again.ask('first', FRESH_START_FIRST_MESSAGE)
  expect(wordsIn(again.material(begunWith([['request', request?.text ?? '']])))).toEqual([
    `request: ${request?.text}`
  ])
})

it('keeps the newest of what the person added when it doesn’t all fit', async () => {
  const chat = await openChat()
  await chat.ask('one', 'Fix the timeout.')
  for (let index = 0; index < 6; index += 1) {
    await chat.say(`s-${index}`, `Step ${index} ${'x'.repeat(9_990)}`)
  }
  const material = chat.material()
  expect(material?.words.map(({ text }) => text.slice(0, 6))).toEqual([
    'Fix th',
    'Step 3',
    'Step 4',
    'Step 5'
  ])
  expect(material?.olderMessages).toBe(3)
})

it('has nothing to go on with before the person asked', async () => {
  const chat = await openChat()
  expect(chat.material()).toBeNull()
})
