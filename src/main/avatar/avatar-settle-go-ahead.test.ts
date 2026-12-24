import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateAskAnswerSubmission } from '../../shared/fork-ask-question-tool/ask-answer-validation'
import type { AskQuestion, AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import { AskAnswerParams } from '../../shared/rpc-contract/ask-params'
import { AvatarDatabase } from './avatar-database'
import { createFakeRpc, inboxItem, REMOTE_HOST } from './avatar-gate.test-fixture'
import { AvatarSettlement } from './avatar-settle'
import { createAvatarStores } from './avatar-stores'

const BUILD_QUESTION: AskQuestion = {
  id: 'build',
  type: 'select',
  question: 'Show each worktree size and a total without changing list order. OK to build?',
  options: [
    { value: 'build', label: 'Build it as described' },
    { value: 'sort', label: 'Build it, but sort largest first' },
    { value: 'change', label: 'Change something' }
  ]
}
const OPTIONAL_NOTES: AskQuestion = {
  id: 'notes',
  type: 'text',
  question: 'Anything to change?',
  required: false
}

const databases: AvatarDatabase[] = []
afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close()
  }
})

function goAhead(spec: AskSpec, hostId = 'local') {
  const database = new AvatarDatabase(':memory:')
  databases.push(database)
  const stores = createAvatarStores(database)
  const rpc = createFakeRpc()
  const release = vi.fn(async () => ({ items: [] }))
  const settlement = new AvatarSettlement({ stores, rpc, hold: { release } })
  const item = stores.inbox.save(
    inboxItem({ kind: 'ask', hostId, holdKey: `ask:${hostId}:ask_build` })
  )
  const rule = stores.rules.add(
    {
      text: 'When an agent asks to go ahead with something I already asked for, answer yes yourself. Real choices are not covered.',
      kind: 'judgment',
      action: null,
      scope: { kind: 'global', id: null },
      coversKinds: ['ask']
    },
    'user'
  )
  rpc.on(hostId, 'ask.snapshot', () => ({ asks: [{ askId: 'ask_build', spec }] }))
  rpc.on(hostId, 'ask.answer', (params) => {
    const submission = AskAnswerParams.parse(params)
    const validation = validateAskAnswerSubmission(spec, submission.answers, submission.skipped)
    if (!validation.ok) {
      throw new Error(JSON.stringify(validation.errors))
    }
    return { committed: true }
  })
  const settle = (answer: { optionId?: string; text?: string } = { optionId: 'build' }) =>
    settlement.run(
      'avatar_settle',
      { itemId: item.id, ruleId: rule.id, answer },
      { sessionId: 'avatar-session', turn: null }
    )
  return { stores, rpc, release, item, rule, settle }
}

describe('settling a go-ahead with optional notes', () => {
  it.each(['local', REMOTE_HOST])(
    'answers on %s and records the confirmed rule receipt',
    async (hostId) => {
      const { stores, rpc, release, item, rule, settle } = goAhead(
        { questions: [BUILD_QUESTION, OPTIONAL_NOTES] },
        hostId
      )

      await expect(settle()).resolves.toMatchObject({ item: { state: 'settled' } })

      expect(rpc.mutations()).toEqual([
        {
          hostId,
          method: 'ask.answer',
          params: {
            askId: 'ask_build',
            answers: {
              build: { value: 'build', label: 'Build it as described', source: 'option' }
            },
            skipped: ['notes']
          }
        }
      ])
      expect(rpc.calls.every((call) => call.hostId === hostId)).toBe(true)
      expect(stores.inbox.get(item.id)).toMatchObject({
        state: 'settled',
        settledBy: { ruleId: rule.id, actions: ['ask.answer'] },
        resolution: { by: 'rule', ruleId: rule.id }
      })
      expect(release).toHaveBeenCalledWith([item.id], 'settled')
      expect(stores.log.list()).toMatchObject([
        {
          kind: 'settled-for-you',
          body: { itemId: item.id, ruleId: rule.id, answer: { optionId: 'build' } }
        }
      ])
    }
  )

  it('can skip notes whose required flag is omitted, matching the ask contract', async () => {
    const { settle } = goAhead({
      questions: [BUILD_QUESTION, { id: 'notes', type: 'text', question: 'Anything to change?' }]
    })
    await expect(settle()).resolves.toMatchObject({ item: { state: 'settled' } })
  })

  it.each<AskQuestion>([
    { ...OPTIONAL_NOTES, required: true },
    { ...BUILD_QUESTION, id: 'another-choice', required: false }
  ])(
    'leaves a card with a second $type question (required: $required) unanswered',
    async (question) => {
      const { stores, rpc, release, item, settle } = goAhead({
        questions: [BUILD_QUESTION, question]
      })

      await expect(settle()).rejects.toMatchObject({
        code: 'avatar_cannot_settle',
        detail: { reason: 'ask-needs-its-card' }
      })
      expect(rpc.mutations()).toEqual([])
      expect(stores.inbox.get(item.id)).toMatchObject({ state: 'held', resolution: null })
      expect(release).not.toHaveBeenCalled()
    }
  )

  it('does not substitute an option when the supplied answer does not fit', async () => {
    const { rpc, settle } = goAhead({ questions: [BUILD_QUESTION, OPTIONAL_NOTES] })
    await expect(settle({ optionId: 'yes' })).rejects.toMatchObject({
      detail: { reason: 'answer-does-not-fit' }
    })
    expect(rpc.mutations()).toEqual([])
  })

  it('never sends words of its own as the answer to a choice under a rule', async () => {
    const { rpc, settle } = goAhead({ questions: [BUILD_QUESTION, OPTIONAL_NOTES] })
    await expect(settle({ text: 'something else' })).rejects.toMatchObject({
      detail: { reason: 'answer-does-not-fit' }
    })
    expect(rpc.mutations()).toEqual([])
  })

  it('keeps the item answerable if the source rejects the submission', async () => {
    const { stores, rpc, release, item, settle } = goAhead({
      questions: [BUILD_QUESTION, OPTIONAL_NOTES]
    })
    rpc.on('local', 'ask.answer', () => ({ committed: false }))

    await expect(settle()).rejects.toMatchObject({ detail: { reason: 'ask-gone' } })
    expect(stores.inbox.get(item.id)).toMatchObject({ state: 'held', resolution: null })
    expect(release).not.toHaveBeenCalled()
    expect(stores.log.list()).toEqual([])
  })
})
