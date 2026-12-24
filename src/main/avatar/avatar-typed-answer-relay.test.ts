import { afterEach, describe, expect, it } from 'vitest'
import type { AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import { AskAnswerParams } from '../../shared/rpc-contract/ask-params'
import { createAskRpcHarness } from '../runtime/rpc/methods/fork-ask-question-tool/ask-rpc-test-harness'
import {
  createGateHarness,
  inboxItem,
  inboxTurn,
  SESSION_ID,
  userTurn
} from './avatar-gate.test-fixture'
import { setupIssueAction } from './avatar-issue-create.test.fixture'

// the question and the typed answer as they appeared in Needs you and on the avatar's first card
const QUESTION =
  "Which things should ShopScout watch for price drops? Today you get 'Down $X' only if you ask again, or an alert if you set a target price with 'Watch price'. Each item checked in the background uses a search."
const TYPED =
  'only the ones I tap. It should be one tap from any result, and tell me at 10 percent cheaper or more.'
// what the person typed to the avatar, word for word (rounds/19/evidence/0036.yml)
const SENT = `For ShopScout, tell that Claude: ${TYPED}`
const PARAPHRASED = `The user says: "${TYPED}" So: watch only items they tap; the one tap works from ANY result, not just Google Shopping cards; no target price; alert only when it is 10% or more cheaper, not on any drop.`
const OPTIONS = [
  { value: 'one_click', label: 'Ones I tap' },
  { value: 'opened', label: 'Every offer I open' },
  { value: 'shown', label: 'Anything shown, no extra searches' }
]
type Asker = {
  question: string
  options: typeof OPTIONS
  projectLabel: string | null
  workspaceLabel: string
  agentLabel?: string | null
  required?: boolean
}
const SHOPSCOUT: Asker = {
  question: QUESTION,
  options: OPTIONS,
  projectLabel: 'workday-shopscout',
  workspaceLabel: 'wrk6-20-tell-me-when-cheaper'
}
const RUNEWRIGHT: Asker = {
  question: "Runewright waves never change today. What should make each day's challenge different?",
  options: [{ value: 'fresh', label: 'A fresh wave mix each day' }],
  projectLabel: 'workday-runewright',
  workspaceLabel: 'wrk-31-daily-challenge'
}
// a later question and the whole message typed for it (rounds/31/evidence/w155-card.yml, w155-turns.txt)
const GREETING: Asker = {
  question: 'What should the greeting on the test page say?',
  options: [
    { value: 'hello', label: 'Hello' },
    { value: 'goodbye', label: 'Goodbye' }
  ],
  projectLabel: null,
  workspaceLabel: 'main',
  required: false
}
const GREETING_SENT =
  'For the greeting: Hello, but followed by the weekday, and only in the morning.'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup()
  }
})

function questionWorld(text = SENT) {
  const sourceHarness = createAskRpcHarness()
  const source = sourceHarness.setup()
  cleanups.push(() => sourceHarness.cleanup())
  const harness = createGateHarness(userTurn(text))
  cleanups.push(() => harness.stores.database.close())
  harness.rpc.on('local', 'ask.snapshot', () => source.call('ask.snapshot', {}))
  harness.rpc.on('local', 'ask.answer', (params) =>
    source.call('ask.answer', AskAnswerParams.parse(params))
  )
  let asked = 0
  const ask = async (where: Asker) => {
    asked += 1
    const spec: AskSpec = {
      questions: [
        {
          id: 'watch',
          type: 'select',
          question: where.question,
          required: where.required ?? true,
          options: where.options
        }
      ]
    }
    const { askId } = await source.registry.register(
      spec,
      { paneKey: null, worktreeId: null },
      { requestId: `question-${asked}` }
    )
    const item = harness.stores.inbox.save(
      inboxItem({
        kind: 'ask',
        holdKey: `ask:local:${askId}`,
        originalText: where.question,
        answerOptions: where.options.map(({ value, label }) => ({ id: value, label })),
        origin: {
          projectLabel: where.projectLabel,
          workspaceLabel: where.workspaceLabel,
          workspaceKind: 'git',
          worktreeId: `${where.projectLabel ?? 'repo'}::/work/${where.workspaceLabel}`,
          paneKey: `tab-${asked}:0`,
          workstreamId: null,
          workstreamLabel: null,
          loopLabel: null,
          agentLabel: where.agentLabel === undefined ? 'Claude' : where.agentLabel
        }
      })
    )
    const answer = (answer: { text?: string; optionId?: string }) =>
      harness.gate.invoke(SESSION_ID, {
        verb: 'question.answer',
        args: { source: { kind: 'inbox-item', itemId: item.id }, answer }
      })
    const received = () => source.call('ask.wait', { askId, chunkMs: 1 })
    return { item, answer, received }
  }
  // a terminal question or a workstream's question: the person may have read it, though the avatar can't answer it
  const waitsOnYou = (kind: 'permission' | 'workstream-escalation', projectLabel: string) =>
    harness.stores.inbox.save(
      inboxItem({
        kind,
        holdKey: `${kind}:local:${projectLabel}`,
        blocked: true,
        originalText: 'Which items should I watch for price drops?',
        origin: {
          projectLabel,
          workspaceLabel: 'wrk6-21-price-table',
          workspaceKind: 'git',
          worktreeId: `${projectLabel}::/work/wrk6-21-price-table`,
          paneKey: 'tab-terminal:0',
          workstreamId: null,
          workstreamLabel: null,
          loopLabel: null,
          agentLabel: 'Claude'
        }
      })
    )
  return { harness, ask, waitsOnYou }
}

describe('a typed answer to a choice question reaches the agent once, in your words', () => {
  it('passes your words on without a card and keeps the 10 percent', async () => {
    const { harness, ask } = questionWorld()
    const shopScout = await ask(SHOPSCOUT)

    await expect(shopScout.answer({ text: TYPED })).resolves.toMatchObject({
      result: { item: { id: shopScout.item.id, state: 'resolved' } }
    })

    expect(harness.floor.holds).toEqual([])
    expect(await shopScout.received()).toMatchObject({
      status: 'answered',
      answers: { watch: { value: TYPED, source: 'other' } }
    })
  })

  it.each([null, 'Price watch'])(
    'passes your words on when the agent is labelled %s',
    async (agentLabel) => {
      const { harness, ask } = questionWorld()
      const shopScout = await ask({ ...SHOPSCOUT, agentLabel })

      await shopScout.answer({ text: TYPED })

      expect(harness.floor.holds).toEqual([])
      expect(await shopScout.received()).toMatchObject({
        answers: { watch: { value: TYPED, source: 'other' } }
      })
    }
  )

  it.each([
    `Tell the Runewright: ${TYPED}`,
    `Tell that Codex: ${TYPED}`,
    `For ShopScout, tell the reviewer: ${TYPED}`
  ])('asks when the words name another agent: %s', async (sent) => {
    const { harness, ask } = questionWorld(sent)
    const shopScout = await ask(SHOPSCOUT)
    harness.floor.outcome = 'declined'

    await expect(shopScout.answer({ text: TYPED })).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['no-rule'])
  })

  it.each([
    {
      sent: `For the digest service, tell that Claude: ${TYPED}`,
      asker: { ...RUNEWRIGHT, workspaceLabel: 'wrk2-19-week-goal-service' }
    },
    {
      sent: `For the Runewright challenge, tell that Claude: ${TYPED}`,
      asker: {
        ...RUNEWRIGHT,
        projectLabel: 'workday-pando',
        workspaceLabel: 'wrk4-3-weekly-challenge'
      }
    },
    {
      sent: SENT,
      asker: { ...RUNEWRIGHT, workspaceLabel: 'link-to-shopscout' }
    }
  ])('asks when only part of a workspace name matches: $sent', async ({ sent, asker }) => {
    const { harness, ask } = questionWorld(sent)
    const waiting = await ask(asker)
    harness.floor.outcome = 'declined'

    await expect(waiting.answer({ text: TYPED })).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['no-rule'])
  })

  it('reaches ShopScout only when Runewright is also waiting', async () => {
    const { harness, ask } = questionWorld()
    const runewright = await ask(RUNEWRIGHT)
    const shopScout = await ask(SHOPSCOUT)
    harness.floor.outcome = 'declined'

    await expect(runewright.answer({ text: TYPED })).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    await shopScout.answer({ text: TYPED })

    expect(harness.floor.holds).toHaveLength(1)
    expect(await shopScout.received()).toMatchObject({
      answers: { watch: { value: TYPED, source: 'other' } }
    })
    expect(await runewright.received()).toMatchObject({ status: 'pending' })
  })

  it('asks when the only question waiting is Runewright', async () => {
    const { harness, ask } = questionWorld()
    const runewright = await ask(RUNEWRIGHT)
    harness.floor.outcome = 'declined'

    await expect(runewright.answer({ text: TYPED })).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['no-rule'])
  })

  it('asks when two ShopScout questions are waiting', async () => {
    const { harness, ask } = questionWorld()
    const first = await ask(SHOPSCOUT)
    await ask(SHOPSCOUT)
    harness.floor.outcome = 'declined'

    await expect(first.answer({ text: TYPED })).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['no-rule'])
  })

  // the agent label is the session title, so a word in it can't rule a question out
  it.each([
    {
      first: { ...SHOPSCOUT, agentLabel: 'Fix the cursor jump' },
      label: 'titled "Fix the cursor jump"'
    },
    { first: { ...SHOPSCOUT, projectLabel: null }, label: 'with no project label' }
  ])(
    'asks when the first asker is $label and a second ShopScout question waits',
    async ({ first }) => {
      const { harness, ask } = questionWorld()
      await ask(first)
      const second = await ask({ ...SHOPSCOUT, agentLabel: 'Price watch' })
      harness.floor.outcome = 'declined'

      await expect(second.answer({ text: TYPED })).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(harness.floor.holds[0]?.reasons).toEqual(['no-rule'])
    }
  )

  it.each(['permission', 'workstream-escalation'] as const)(
    'asks when a ShopScout %s item also waits on you',
    async (kind) => {
      const { harness, ask, waitsOnYou } = questionWorld()
      const shopScout = await ask({ ...SHOPSCOUT, agentLabel: 'Price watch' })
      waitsOnYou(kind, 'workday-shopscout')
      harness.floor.outcome = 'declined'

      await expect(shopScout.answer({ text: TYPED })).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(harness.floor.holds[0]?.reasons).toEqual(['no-rule'])
    }
  )

  it('reaches ShopScout when the terminal question waiting is in Runewright', async () => {
    const { harness, ask, waitsOnYou } = questionWorld()
    const shopScout = await ask(SHOPSCOUT)
    waitsOnYou('permission', 'workday-runewright')

    await shopScout.answer({ text: TYPED })

    expect(harness.floor.holds).toEqual([])
    expect(await shopScout.received()).toMatchObject({
      answers: { watch: { value: TYPED, source: 'other' } }
    })
  })

  it('asks when "that Claude" is all that narrows it', async () => {
    const { harness, ask } = questionWorld(`Tell that Claude: ${TYPED}`)
    const shopScout = await ask(SHOPSCOUT)
    await ask(RUNEWRIGHT)
    harness.floor.outcome = 'declined'

    await expect(shopScout.answer({ text: TYPED })).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
  })

  it('passes the whole "For the greeting:" message on without a card when it is the one question open', async () => {
    const { harness, ask } = questionWorld(GREETING_SENT)
    const greeting = await ask(GREETING)

    await expect(greeting.answer({ text: GREETING_SENT })).resolves.toMatchObject({
      result: { item: { id: greeting.item.id, state: 'resolved' } }
    })

    expect(harness.floor.holds).toEqual([])
    expect(await greeting.received()).toMatchObject({
      status: 'answered',
      answers: { watch: { value: GREETING_SENT, source: 'other' } }
    })
  })

  it('asks when the whole "For the greeting:" message is sent while a second question is open', async () => {
    const { harness, ask } = questionWorld(GREETING_SENT)
    const greeting = await ask(GREETING)
    await ask(SHOPSCOUT)
    harness.floor.outcome = 'declined'

    await expect(greeting.answer({ text: GREETING_SENT })).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['no-rule'])
  })

  it('asks once for a reworded answer, then sends it rather than coming back with a bare option', async () => {
    const { harness, ask } = questionWorld()
    const shopScout = await ask(SHOPSCOUT)

    await shopScout.answer({ text: PARAPHRASED })

    expect(harness.floor.holds).toHaveLength(1)
    expect(harness.floor.holds[0]).toMatchObject({
      reasons: ['no-rule'],
      summary: expect.stringContaining('Which things should ShopScout watch for price drops?'),
      prompts: [PARAPHRASED]
    })
    expect(await shopScout.received()).toMatchObject({
      status: 'answered',
      answers: { watch: { value: PARAPHRASED, source: 'other' } }
    })
  })

  it('names the choice on the card instead of showing only one_click', async () => {
    const { harness, ask } = questionWorld()
    const shopScout = await ask(SHOPSCOUT)
    harness.floor.outcome = 'declined'

    await expect(shopScout.answer({ optionId: 'one_click' })).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })

    expect(harness.floor.holds[0]?.prompts).toEqual([])
    expect(harness.floor.holds[0]?.actionDetails).toEqual(['It would pick: Ones I tap (one_click)'])
  })
})

describe('closing an issue someone already closed', () => {
  // the merging agent's report from the avatar's inbox turn, then the update that failed with a conflict
  const REPORT =
    'WRK4-27 merged: https://github.com/zpyoung/workday-pando/pull/45 (34d793a), mac / checks green on head 9e12776. Not done: WRK4-27 is NOT marked done (I found no CLI way to write to that list), so please mark it.'

  it('reads the issue and asks nothing when it is already done', async () => {
    const { harness, call, saved, show, issues } = setupIssueAction(undefined, undefined, REPORT)
    harness.session.turn = inboxTurn([])
    issues.set(call.args.projectKey, new Set(['WRK4-27']))
    show.mockImplementation(async () => ({
      ok: true,
      value: { issue: { id: 'WRK4-27', status: 'done', revision: 2 } }
    }))

    const { result } = await harness.gate.invoke(SESSION_ID, {
      ...call,
      args: {
        ...call.args,
        name: 'update',
        input: { id: 'WRK4-27', ifRevision: 1, status: 'done' }
      }
    })

    expect(harness.floor.holds).toEqual([])
    expect(saved).toEqual([])
    expect(result).toMatchObject({ ok: true, value: { issue: { id: 'WRK4-27', status: 'done' } } })
  })

  it('still asks before closing an issue that is open', async () => {
    const { harness, call, saved, show, issues } = setupIssueAction(undefined, undefined, REPORT)
    harness.session.turn = inboxTurn([])
    issues.set(call.args.projectKey, new Set(['WRK4-27']))
    show.mockImplementation(async () => ({
      ok: true,
      value: { issue: { id: 'WRK4-27', status: 'todo', revision: 1 } }
    }))
    harness.floor.outcome = 'declined'

    await expect(
      harness.gate.invoke(SESSION_ID, {
        ...call,
        args: {
          ...call.args,
          name: 'update',
          input: { id: 'WRK4-27', ifRevision: 1, status: 'done' }
        }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds).toHaveLength(1)
    expect(saved).toEqual([])
  })
})
