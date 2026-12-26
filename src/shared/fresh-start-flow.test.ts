import { expect, it } from 'vitest'
import { freshStartCaller } from './fresh-start-caller'
import { FreshStartFlow, type FreshStartStep } from './fresh-start-flow'

const PREVIEW = { ok: true, previewId: 'preview-1', isWorking: false, kept: [], left: [] }
const STARTED = { ok: true, sessionId: 'chat-2', agent: 'pi' }

type Call = { method: string; params: unknown }

/** A client whose calls the host answers in turn; an error is an answer that got lost. */
function client(answers: unknown[]) {
  const calls: Call[] = []
  const opened: string[] = []
  let operations = 0
  const caller = freshStartCaller(
    {
      call: async (method, params) => {
        calls.push({ method, params })
        const answer = answers.shift()
        if (answer instanceof Error) {
          throw answer
        }
        return answer
      },
      newOperationId: () => `operation-${(operations += 1)}`
    },
    'chat-1'
  )
  const flow = new FreshStartFlow(
    () => caller,
    ({ sessionId }) => opened.push(sessionId)
  )
  /** Does one thing and waits for the step it ends in. */
  const settle = (act: () => void) =>
    new Promise<FreshStartStep>((resolve) => {
      const stop = flow.subscribe(() => {
        const step = flow.getStep()
        if (step.at !== 'checking' && step.at !== 'starting') {
          stop()
          resolve(step)
        }
      })
      act()
    })
  const starts = () => calls.filter(({ method }) => method === 'agentSession.freshStart')
  return { flow, settle, starts, opened }
}

it('asks again about a lost answer under the same operation, and opens the chat it made', async () => {
  const { flow, settle, starts, opened } = client([PREVIEW, new Error('lost'), STARTED])
  await settle(flow.open)

  expect(await settle(() => flow.confirm('  leave the retries  '))).toMatchObject({
    at: 'stopped',
    reason: 'unconfirmed'
  })
  expect(opened).toEqual([])
  expect(await settle(flow.again)).toEqual({ at: 'idle' })
  expect(opened).toEqual(['chat-2'])

  const [first, second] = starts()
  expect(first?.params).toMatchObject({
    previewId: 'preview-1',
    note: 'leave the retries',
    envelope: { sessionId: 'chat-1', clientOperationId: 'operation-1' }
  })
  expect(second).toEqual(first)
})

it('starts nothing when it is closed, and shows a new preview after the chat moved on', async () => {
  const { flow, settle, starts } = client([
    PREVIEW,
    PREVIEW,
    { ok: false, reason: 'changed' },
    { ...PREVIEW, previewId: 'preview-2' }
  ])
  await settle(flow.open)
  await settle(flow.close)
  expect(starts()).toEqual([])

  await settle(flow.open)
  expect(await settle(() => flow.confirm())).toEqual({ at: 'stopped', reason: 'changed' })
  expect(await settle(flow.again)).toMatchObject({
    at: 'confirming',
    preview: { previewId: 'preview-2' }
  })
  expect(starts()).toHaveLength(1)
})

it('reads a reason and an item only a newer host knows', async () => {
  const { flow, settle } = client([
    { ok: false, reason: 'because-of-tomorrow' },
    { ...PREVIEW, corrections: { remaining: 1 }, somethingNew: true }
  ])
  expect(await settle(flow.open)).toEqual({ at: 'stopped', reason: 'unrecognized' })
  expect(await settle(flow.again)).toMatchObject({
    at: 'confirming',
    preview: { corrections: { remaining: 1 } }
  })
})
