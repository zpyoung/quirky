import { describe, expect, it } from 'vitest'
import { turnUndoCaller } from './turn-undo-caller'
import { TurnUndoFlow } from './turn-undo-flow'

const PREVIEW = {
  ok: true,
  previewId: 'preview-1',
  files: [{ path: 'a.ts', outcome: 'undo' }],
  otherWriters: []
}
const DONE = { ok: true, value: { ok: true, files: [{ path: 'a.ts', state: 'undone' }] } }

type Call = { method: string; params: unknown }

/** A client whose calls the host answers in turn; an error is an answer that got lost. */
function client(answers: unknown[]) {
  const calls: Call[] = []
  let operations = 0
  const caller = turnUndoCaller(
    {
      call: async (method, params) => {
        calls.push({ method, params })
        const answer = answers.shift()
        if (answer instanceof Error) {
          throw answer
        }
        return answer
      },
      readFence: async () => 3,
      newOperationId: () => `operation-${(operations += 1)}`
    },
    'chat'
  )
  const flow = new TurnUndoFlow('turn', () => caller)
  /** Does one thing and waits for the step it ends in. */
  const settle = (act: () => void) =>
    new Promise<ReturnType<typeof flow.getStep>>((resolve) => {
      const stop = flow.subscribe(() => {
        const step = flow.getStep()
        if (step.at !== 'checking' && step.at !== 'undoing') {
          stop()
          resolve(step)
        }
      })
      act()
    })
  const undos = () => calls.filter(({ method }) => method === 'agentSession.turnUndo')
  return { flow, settle, calls, undos }
}

describe('an undo from its preview to its answer', () => {
  it('asks again about a lost answer under the same operation', async () => {
    const { flow, settle, undos } = client([PREVIEW, new Error('lost'), DONE])
    await settle(() => flow.start())

    expect(await settle(flow.confirm)).toMatchObject({
      at: 'stopped',
      stop: { reason: 'unconfirmed' }
    })
    expect(await settle(flow.again)).toEqual({ at: 'idle' })

    const [first, second] = undos()
    expect(first?.params).toMatchObject({
      turnId: 'turn',
      previewId: 'preview-1',
      envelope: { clientOperationId: 'operation-1', expectedRuntimeFence: 3 }
    })
    expect(second).toEqual(first)
  })

  it('does not call a lost undo undone nothing when the repeat isn’t taken either', async () => {
    const refusal = { ok: false, refusal: { code: 'agent_session_operation_invalid' } }
    const { flow, settle, undos } = client([PREVIEW, new Error('lost'), refusal, DONE])
    await settle(() => flow.start())
    await settle(flow.confirm)

    expect(await settle(flow.again)).toMatchObject({ stop: { reason: 'unconfirmed' } })
    await settle(flow.again)
    expect(new Set(undos().map(({ params }) => JSON.stringify(params))).size).toBe(1)
  })

  it('takes a new preview of the same files after a refusal that changed nothing', async () => {
    const changed = { ok: true, value: { ok: false, reason: 'changed' } }
    const { flow, settle, calls } = client([PREVIEW, changed, { ...PREVIEW, previewId: null }])
    await settle(() => flow.start(['a.ts']))

    expect(await settle(flow.confirm)).toEqual({
      at: 'stopped',
      stop: { ok: false, reason: 'changed' }
    })
    expect(await settle(flow.again)).toMatchObject({ at: 'confirming' })
    expect(calls.at(-1)).toEqual({
      method: 'agentSession.turnUndoPreview',
      params: { sessionId: 'chat', turnId: 'turn', paths: ['a.ts'] }
    })
  })

  it('sends one undo however often the confirmation is pressed, and can’t be closed meanwhile', async () => {
    const { flow, settle, undos } = client([PREVIEW, DONE])
    await settle(() => flow.start())

    await settle(() => {
      flow.confirm()
      flow.confirm()
      flow.close()
      expect(flow.getStep().at).toBe('undoing')
    })
    expect(undos()).toHaveLength(1)
  })

  it('reads a reason a newer host added as one this client can’t name', async () => {
    const { flow, settle } = client([{ ok: false, reason: 'some-new-reason' }])
    expect(await settle(() => flow.start())).toMatchObject({
      at: 'stopped',
      stop: { reason: 'unrecognized' }
    })
  })
})
