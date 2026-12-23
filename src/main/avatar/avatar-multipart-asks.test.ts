import { afterEach, describe, expect, it } from 'vitest'
import type { AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import { AskAnswerParams } from '../../shared/rpc-contract/ask-params'
import { createAskRpcHarness } from '../runtime/rpc/methods/fork-ask-question-tool/ask-rpc-test-harness'
import {
  createGateHarness,
  inboxItem,
  REMOTE_HOST,
  SESSION_ID,
  userTurn
} from './avatar-gate.test-fixture'

const SPEC: AskSpec = {
  questions: [
    {
      id: 'editing',
      header: 'Day notes in results',
      type: 'select',
      question: 'Can day notes be edited from search results?',
      required: true,
      options: [{ value: 'editable', label: 'Editable there too (recommended)' }]
    },
    {
      id: 'after-edit',
      type: 'select',
      question: 'What happens when an edit no longer matches?',
      required: true,
      options: [{ value: 'keep', label: 'Keep until the next search (recommended)' }]
    },
    {
      id: 'cutoff',
      type: 'select',
      question: 'Do day-note-only days use the same cut-off?',
      required: true,
      options: [{ value: 'same', label: 'Same cut-off (recommended)' }]
    },
    {
      id: 'hidden',
      type: 'confirm',
      question: 'Find day notes when all repositories are hidden?',
      required: true
    },
    { id: 'notes', type: 'text', question: 'Anything else?' }
  ]
}
const ANSWER = {
  answers: {
    editing: { value: 'editable', source: 'option' },
    'after-edit': { value: 'keep', source: 'option' },
    cutoff: { value: 'same', source: 'option' },
    hidden: { value: true, source: 'input' }
  },
  skipped: ['notes']
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup()
  }
})

async function multipartAsk(hostId = 'local', spec = SPEC) {
  const sourceHarness = createAskRpcHarness()
  const source = sourceHarness.setup()
  cleanups.push(() => sourceHarness.cleanup())
  const harness = createGateHarness(userTurn('Take your picks on all of those.'))
  cleanups.push(() => harness.stores.database.close())
  const { askId } = await source.registry.register(
    spec,
    { paneKey: null, worktreeId: null },
    { requestId: 'digest-search-choices' }
  )
  const item = harness.stores.inbox.save(
    inboxItem({ kind: 'ask', hostId, holdKey: `ask:${hostId}:${askId}` })
  )
  harness.rpc.on(hostId, 'ask.snapshot', () => source.call('ask.snapshot', {}))
  harness.rpc.on(hostId, 'ask.answer', (params) =>
    source.call('ask.answer', AskAnswerParams.parse(params))
  )
  return { harness, source, askId, item }
}

describe('avatar answers to multi-part CLI ask cards', () => {
  it.each([
    ['local', false],
    ['local', true],
    [REMOTE_HOST, false],
    [REMOTE_HOST, true]
  ] as const)('settles the original card on %s (covered by rule: %s)', async (hostId, covered) => {
    const { harness, source, askId, item } = await multipartAsk(hostId)
    const rule = covered
      ? harness.stores.rules.add(
          {
            text: 'Take the recommended options for small search details.',
            kind: 'judgment',
            action: null,
            scope: { kind: 'global', id: null },
            coversKinds: ['ask']
          },
          'user'
        )
      : null

    const { result } = await harness.gate.invoke(SESSION_ID, {
      verb: 'question.answer',
      args: {
        source: { kind: 'inbox-item', itemId: item.id },
        answer: ANSWER,
        ...(rule === null ? {} : { ruleId: rule.id })
      }
    })

    const state = covered ? 'settled' : 'resolved'
    expect(result).toMatchObject({ item: { id: item.id, state } })
    expect(harness.stores.inbox.get(item.id)?.state).toBe(state)
    expect(source.registry.listOpen()).toEqual([])
    expect(await source.call('ask.wait', { askId, chunkMs: 1 })).toMatchObject({
      status: 'partial',
      answers: {
        editing: { value: 'editable', label: 'Editable there too (recommended)', source: 'option' },
        'after-edit': { value: 'keep', label: 'Keep until the next search (recommended)' },
        cutoff: { value: 'same', label: 'Same cut-off (recommended)' },
        hidden: { value: true, source: 'input' }
      },
      skipped: ['notes']
    })
    expect(harness.rpc.mutations()).toEqual([
      { hostId, method: 'ask.answer', params: { askId, ...ANSWER } }
    ])
    expect(harness.releases).toContainEqual({
      itemIds: [item.id],
      outcome: covered ? 'settled' : 'resolved-elsewhere'
    })
    if (covered) {
      expect(harness.floor.holds).toEqual([])
      expect(harness.stores.log.list()).toContainEqual(
        expect.objectContaining({
          kind: 'settled-for-you',
          body: expect.objectContaining({ answer: ANSWER })
        })
      )
    } else {
      expect(harness.floor.holds).toHaveLength(1)
      expect(harness.floor.holds[0]?.actionDetails).toEqual([
        'Can day notes be edited from search results?: Editable there too (recommended)',
        'What happens when an edit no longer matches?: Keep until the next search (recommended)',
        'Do day-note-only days use the same cut-off?: Same cut-off (recommended)',
        'Find day notes when all repositories are hidden?: Yes',
        'Anything else?: skipped'
      ])
      expect(harness.floor.holds[0]?.prompts).toEqual([])
    }
  })

  it('previews option labels, written answers and notes without trusting supplied labels', async () => {
    const { harness, source, item } = await multipartAsk('local', {
      questions: [
        {
          id: 'labels',
          type: 'multiselect',
          question: 'Where should match labels appear?',
          options: [
            { value: 'day', label: 'Day notes' },
            { value: 'change', label: 'Changes' }
          ]
        },
        { id: 'limit', type: 'number', question: 'How many changes?' },
        { id: 'start', type: 'date', question: 'Starting when?' },
        {
          id: 'editing',
          type: 'select',
          question: 'Allow editing?',
          options: [{ value: 'yes', label: 'Editable' }]
        },
        { id: 'notes', type: 'text', question: 'Anything else?' }
      ]
    })

    await harness.gate.invoke(SESSION_ID, {
      verb: 'question.answer',
      args: {
        source: { kind: 'inbox-item', itemId: item.id },
        answer: {
          answers: {
            labels: { values: ['day', 'change'], labels: ['Misleading label'], other: 'Headings' },
            limit: { value: 100 },
            start: { value: '2026-12-23' },
            editing: { value: 'yes', label: 'Read-only', note: 'Keep the same buttons.' },
            notes: { value: 'Only update after the next search.' }
          }
        }
      }
    })

    expect(harness.floor.holds[0]?.actionDetails).toEqual([
      'Where should match labels appear?: Day notes, Changes, Headings',
      'How many changes?: 100',
      'Starting when?: 2026-12-23',
      'Allow editing?: Editable (note: Keep the same buttons.)',
      'Anything else?: Only update after the next search.'
    ])
    expect(source.registry.listOpen()).toEqual([])
  })

  it.each(['unavailable', 'malformed', 'missing'] as const)(
    'shows the complete submission when the source snapshot is %s',
    async (snapshot) => {
      const { harness, source, item, askId } = await multipartAsk(REMOTE_HOST)
      harness.rpc.on(REMOTE_HOST, 'ask.snapshot', () => {
        if (snapshot === 'unavailable') {
          throw new Error('Host unavailable')
        }
        return snapshot === 'missing'
          ? { asks: [] }
          : { asks: [{ askId, spec: { questions: [{ id: 'editing', type: 'select' }] } }] }
      })
      harness.floor.outcome = 'declined'

      await expect(
        harness.gate.invoke(SESSION_ID, {
          verb: 'question.answer',
          args: { source: { kind: 'inbox-item', itemId: item.id }, answer: ANSWER }
        })
      ).rejects.toMatchObject({ code: 'avatar_floor_declined' })

      expect(harness.floor.holds[0]?.actionDetails).toEqual([JSON.stringify(ANSWER, null, 2)])
      expect(harness.rpc.mutations()).toEqual([])
      expect(source.registry.listOpen()).toHaveLength(1)
      expect(harness.stores.inbox.get(item.id)).toEqual(item)
    }
  )

  it('sends nothing and leaves the original card open when approval is declined', async () => {
    const { harness, source, item } = await multipartAsk()
    harness.floor.outcome = 'declined'

    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'question.answer',
        args: { source: { kind: 'inbox-item', itemId: item.id }, answer: ANSWER }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })

    expect(harness.rpc.mutations()).toEqual([])
    expect(source.registry.listOpen()).toHaveLength(1)
    expect(harness.stores.inbox.get(item.id)?.state).toBe('held')
  })

  it.each([
    {
      answers: { ...ANSWER.answers, editing: { value: 'unknown', source: 'option' } },
      skipped: ['notes']
    },
    { answers: { ...ANSWER.answers, unknown: { value: 'yes' } }, skipped: ['notes'] },
    { answers: { editing: ANSWER.answers.editing }, skipped: ['notes'] },
    { answers: ANSWER.answers, skipped: ['hidden', 'notes'] },
    { answers: ANSWER.answers, skipped: ['notes', 'unknown'] }
  ])('keeps both cards open after a rejected submission: %j', async (answer) => {
    const { harness, source, item, askId } = await multipartAsk()

    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'question.answer',
        args: { source: { kind: 'inbox-item', itemId: item.id }, answer }
      })
    ).rejects.toThrow()

    expect(harness.rpc.mutations()).toEqual([
      { hostId: 'local', method: 'ask.answer', params: { askId, ...answer } }
    ])
    expect(harness.floor.holds[0]?.actionDetails).toEqual([JSON.stringify(answer, null, 2)])
    expect(source.askDb.getAsk(askId)?.status).toBe('registered')
    expect(harness.stores.inbox.get(item.id)).toEqual(item)
    expect(harness.releases).toEqual([])
  })

  it('refuses per-question answers for a loop instead of resuming it', async () => {
    const harness = createGateHarness(userTurn('Answer these.'))
    cleanups.push(() => harness.stores.database.close())
    const item = harness.stores.inbox.save(
      inboxItem({ kind: 'loop-paused', holdKey: 'loop:loop-billing:paused' })
    )

    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'question.answer',
        args: { source: { kind: 'inbox-item', itemId: item.id }, answer: ANSWER }
      })
    ).rejects.toMatchObject({ code: 'avatar_verb_refused' })

    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations()).toEqual([])
    expect(harness.stores.inbox.get(item.id)?.state).toBe('held')
  })
})
