import { useRef } from 'react'
import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountHook } from '../test-support/mounted-react'
import type { AgentSessionPromptResult } from '../../../src/shared/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  type StructuredAgentSessionState
} from '../../../src/shared/structured-agent-session-reducer'
import { encodeAgentSessionQuestionAnswers } from '../../../src/shared/agent-session-question-answer'
import { formatQuestionFreeTextAnswer } from './mobile-native-chat-question'
import {
  projectStructuredQuestion,
  type StructuredQuestionItem
} from './mobile-structured-agent-prompts'
import type {
  StructuredAgentSessionMutate,
  StructuredAgentSessionMutationResult
} from './mobile-structured-agent-session-rpc'
import { groupedQuestionPromptKey } from './mobile-structured-grouped-question'
import { useMobileStructuredPromptResponses } from './use-mobile-structured-prompt-responses'

type PromptResponses = ReturnType<typeof useMobileStructuredPromptResponses>

function groupedPrompt(itemId: string, revision: number): AgentJournalRenderItem {
  const question = (id: string, text: string, label: string) => ({
    id,
    question: text,
    multiSelect: false,
    options: [
      { id: `${id}:choice-1`, label },
      { id: `${id}:choice-2`, label: `Another ${label.toLowerCase()}` }
    ]
  })
  return {
    itemId,
    revision,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'question',
      question: '2 grouped questions from Claude',
      options: [],
      questions: [question('q1', 'First?', 'One'), question('q2', 'Second?', 'Two')],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

/** The grouped prompt with a typed-answer field on the question at `index`. */
function groupedPromptTypedAt(index: 0 | 1): AgentJournalRenderItem {
  const base = groupedPrompt('item-g', 1)
  if (base.body.kind !== 'question' || !base.body.questions) {
    throw new Error('expected a grouped question')
  }
  const questions = base.body.questions.map((question, at) =>
    at === index ? { ...question, freeTextQuestionId: question.id } : question
  )
  return { ...base, body: { ...base.body, questions } }
}

function sessionState(prompt: AgentJournalRenderItem): StructuredAgentSessionState {
  return { ...EMPTY_STRUCTURED_AGENT_SESSION, status: 'ready', items: [prompt] }
}

function projectedResponse(prompt: AgentJournalRenderItem, draft: PromptResponses['groupedDraft']) {
  const projected = projectStructuredQuestion(prompt, draft)
  const response = projected?.optionTokens[0]
  if (!response) {
    throw new Error('Grouped question did not project an option response')
  }
  return response
}

type Props = {
  sessionKey?: string
  prompt: AgentJournalRenderItem
  mutate: StructuredAgentSessionMutate
  questionAnswersSupported?: boolean | null
  onSendError?: (message: string) => void
}

function mount(initial: Props) {
  const mounted = mountHook((props: Props) => {
    const stateRef = useRef(sessionState(props.prompt))
    stateRef.current = sessionState(props.prompt)
    return useMobileStructuredPromptResponses({
      stateRef,
      sessionKey: props.sessionKey ?? 'session-a',
      mutate: props.mutate,
      questionAnswersSupported: props.questionAnswersSupported ?? null,
      onSendError: props.onSendError ?? vi.fn()
    })
  }, initial)
  const respond = async (answer: string) => {
    let accepted = false
    await act(async () => {
      accepted = await mounted.current.respondQuestion(answer)
    })
    return accepted
  }
  return { mounted, respond, hook: () => mounted.current }
}

describe('useMobileStructuredPromptResponses', () => {
  it.each([
    ['another session', 'session-b', groupedPrompt('item-b', 1)],
    ['a newer prompt revision', 'session-a', groupedPrompt('item-a', 2)]
  ])(
    'does not let a completed grouped response clear %s draft',
    async (_, nextSession, nextPrompt) => {
      const firstPrompt = groupedPrompt('item-a', 1)
      let resolveMutation!: (
        value: StructuredAgentSessionMutationResult<AgentSessionPromptResult>
      ) => void
      const pendingMutation = new Promise<
        StructuredAgentSessionMutationResult<AgentSessionPromptResult>
      >((resolve) => {
        resolveMutation = resolve
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub cannot produce the generic mutate's per-call value type.
      const mutate = vi.fn(() => pendingMutation) as unknown as StructuredAgentSessionMutate
      const { mounted, respond, hook } = mount({ prompt: firstPrompt, mutate })

      await respond(projectedResponse(firstPrompt, null))
      let firstSubmission!: Promise<boolean>
      act(() => {
        firstSubmission = hook().respondQuestion(
          projectedResponse(firstPrompt, hook().groupedDraft)
        )
      })

      mounted.rerender({ sessionKey: nextSession, prompt: nextPrompt, mutate })
      await respond(projectedResponse(nextPrompt, null))
      expect(hook().groupedDraft?.answers).toHaveLength(1)

      await act(async () => {
        resolveMutation({
          status: 'accepted',
          value: {
            itemId: firstPrompt.itemId,
            revision: firstPrompt.revision,
            resolution: {
              state: 'resolved',
              selectedOptionId: 'q2:choice-1',
              resolvedBy: 'mobile',
              resolvedAt: 2
            }
          },
          sameFence: true
        })
        await firstSubmission
      })

      expect(hook().groupedDraft?.promptKey).toBe(
        groupedQuestionPromptKey(nextPrompt.itemId, nextPrompt.revision)
      )
      expect(hook().groupedDraft?.answers).toHaveLength(1)
    }
  )

  describe('answer wire', () => {
    const LONG_ANSWER = 'Proceed with the replacement, but wait for the capture. '.repeat(30).trim()
    const TOO_LONG = 'Update Quirky on your computer to send answers this long'
    const SINGLE_FIELDS = { itemId: 'item-s', expectedRevision: 3 }
    const GROUPED_FIELDS = { itemId: 'item-g', expectedRevision: 1 }

    function singlePrompt(): StructuredQuestionItem {
      return {
        itemId: 'item-s',
        revision: 3,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'question',
          question: 'Anything else?',
          options: [
            { id: 'yes', label: 'Yes' },
            { id: 'no', label: 'No' }
          ],
          freeTextQuestionId: 'notes',
          resolution: {
            state: 'pending',
            selectedOptionId: null,
            resolvedBy: null,
            resolvedAt: null
          }
        }
      }
    }

    /** Mounts over a mutate that records what was sent; its verdict is irrelevant to the wire. */
    function mountRecording(
      prompt: AgentJournalRenderItem,
      questionAnswersSupported: boolean | null
    ) {
      const sent: { method: string; fields: Record<string, unknown> }[] = []
      const mutate: StructuredAgentSessionMutate = async (method, _fingerprint, fields) => {
        sent.push({ method, fields })
        return { status: 'rejected' }
      }
      const onSendError = vi.fn()
      const props = { prompt, mutate, questionAnswersSupported, onSendError }
      const sentFields = () => {
        expect(sent).toHaveLength(1)
        expect(sent[0]!.method).toBe('agentSession.respondToQuestion')
        return sent[0]!.fields
      }
      return { ...mount(props), props, sent, sentFields, onSendError }
    }

    const typed = (prompt: AgentJournalRenderItem, text: string) =>
      formatQuestionFreeTextAnswer(projectStructuredQuestion(prompt)!, text)

    const LONG_STRUCTURED = {
      answers: [{ questionId: 'notes', optionIds: [], other: LONG_ANSWER }]
    }

    it.each([
      {
        name: 'sends a long typed answer as structured answers to a capable host',
        supported: true,
        text: LONG_ANSWER,
        wire: LONG_STRUCTURED
      },
      {
        name: 'packs a typed answer into the option id for a host that predates answers',
        supported: null,
        text: '  DuckDB  ',
        wire: { optionId: 'notes:DuckDB' }
      },
      {
        name: 'tries structured answers for an answer too long to pack while support is unknown',
        supported: null,
        text: LONG_ANSWER,
        wire: LONG_STRUCTURED
      }
    ])('$name', async ({ supported, text, wire }) => {
      const prompt = singlePrompt()
      const { respond, sentFields } = mountRecording(prompt, supported)
      await respond(typed(prompt, text))
      expect(sentFields()).toEqual({ ...SINGLE_FIELDS, ...wire })
    })

    it('tells the user to update an older host instead of sending an answer it must refuse', async () => {
      const prompt = singlePrompt()
      const { respond, sent, onSendError } = mountRecording(prompt, false)

      expect(await respond(typed(prompt, LONG_ANSWER))).toBe(false)
      expect(sent).toEqual([])
      expect(onSendError).toHaveBeenCalledWith(TOO_LONG)
    })

    it.each([
      [true, { answers: [{ questionId: 'notes', optionIds: ['no'] }] }],
      [false, { optionId: 'no' }]
    ])(
      'answers an option tap for the question it was shown on (answers: %s)',
      async (supported, wire) => {
        const prompt = singlePrompt()
        const { respond, sentFields } = mountRecording(prompt, supported)
        await respond(projectStructuredQuestion(prompt)!.optionTokens[1]!)
        expect(sentFields()).toEqual({ ...SINGLE_FIELDS, ...wire })
      }
    )

    it.each([true, false])('submits a grouped question once (answers: %s)', async (supported) => {
      const prompt = groupedPrompt('item-g', 1)
      const { respond, hook, sentFields } = mountRecording(prompt, supported)

      await respond(projectedResponse(prompt, null))
      await respond(projectedResponse(prompt, hook().groupedDraft))

      const answers = [
        { questionId: 'q1', optionIds: ['q1:choice-1'] },
        { questionId: 'q2', optionIds: ['q2:choice-1'] }
      ]
      expect(sentFields()).toEqual({
        ...GROUPED_FIELDS,
        ...(supported ? { answers } : { optionId: encodeAgentSessionQuestionAnswers(answers) })
      })
    })

    // Claude always sends a question list, so this is the path a long typed Claude answer takes.
    it.each([
      [true, true],
      [null, true],
      [false, false]
    ])('submits a grouped long typed answer (answers: %s)', async (supported, expectSent) => {
      const prompt = groupedPromptTypedAt(1)
      const { respond, hook, sent, sentFields, onSendError } = mountRecording(prompt, supported)

      await respond(projectedResponse(prompt, null))
      const step = projectStructuredQuestion(prompt, hook().groupedDraft)!
      await respond(formatQuestionFreeTextAnswer(step, LONG_ANSWER))

      if (!expectSent) {
        expect(sent).toEqual([])
        expect(onSendError).toHaveBeenCalledWith(TOO_LONG)
        return
      }
      expect(sentFields()).toEqual({
        ...GROUPED_FIELDS,
        answers: [
          { questionId: 'q1', optionIds: ['q1:choice-1'] },
          { questionId: 'q2', optionIds: [], other: LONG_ANSWER }
        ]
      })
    })

    it('keeps a grouped draft an older host cannot take so it sends after an update', async () => {
      const prompt = groupedPromptTypedAt(0)
      const { mounted, respond, hook, props, sent, sentFields, onSendError } = mountRecording(
        prompt,
        false
      )

      expect(await respond(typed(prompt, LONG_ANSWER))).toBe(true)
      await respond(projectedResponse(prompt, hook().groupedDraft))

      expect(sent).toEqual([])
      expect(onSendError).toHaveBeenCalledWith(TOO_LONG)
      expect(hook().groupedDraft).not.toBeNull()

      mounted.rerender({ ...props, questionAnswersSupported: true })
      await respond(projectedResponse(prompt, hook().groupedDraft))

      expect(sentFields()).toEqual({
        ...GROUPED_FIELDS,
        answers: [
          { questionId: 'q1', optionIds: [], other: LONG_ANSWER },
          { questionId: 'q2', optionIds: ['q2:choice-1'] }
        ]
      })
    })

    it('names the single question an option tap answers when the prompt has no typed field', async () => {
      const base = singlePrompt()
      const { freeTextQuestionId: _omitted, ...body } = base.body
      const prompt: StructuredQuestionItem = { ...base, body }
      const { respond, sentFields } = mountRecording(prompt, true)

      await respond(projectStructuredQuestion(prompt)!.optionTokens[0]!)

      expect(sentFields()).toEqual({
        ...SINGLE_FIELDS,
        answers: [{ questionId: 'q1', optionIds: ['yes'] }]
      })
    })
  })
})
