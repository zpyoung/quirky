import { describe, expect, it, vi } from 'vitest'
import { MAX_CHAT_REPLY_BYTES } from '../../shared/plugins/session-chats'
import { HOST_TEST_NOW } from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import {
  answer,
  CHAT,
  dispatch,
  DONE,
  installPluginChatRig,
  openTurn,
  plugin,
  read,
  readReply,
  rest,
  restart,
  rig,
  running,
  saveConversation,
  start,
  turn,
  write
} from './plugin-chat-test-rig'

installPluginChatRig()

const goOn = (sessionId: string) =>
  dispatch('sessions.continueChat', {
    operationId: 'repair-1',
    projectKey: 'project:a',
    sessionId,
    prompt: 'Go on'
  })

const taken = (messages: number) =>
  vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(messages))

describe('sessions.readReply', () => {
  it('answers what the agent wrote, also after a stop and a restart, to its own plugin only', async () => {
    const sessionId = await running(undefined)
    await answer(sessionId, 'turn-1', 'No defects.', { ...DONE, model: 'claude-opus-4-5-20251101' })
    const reply = {
      found: true,
      reply: {
        operationId: CHAT.operationId,
        text: 'No defects.',
        isComplete: true,
        outcome: 'completed',
        finishedAt: new Date(HOST_TEST_NOW).toISOString(),
        model: 'claude-opus-4-5-20251101'
      }
    }
    expect(await readReply(sessionId)).toEqual(reply)
    expect(await readReply(sessionId, 'project:a', plugin([], 'other'))).toEqual({ found: false })
    await expect(readReply(sessionId, 'project:b')).rejects.toThrow('scope_denied')

    const stop = { operationId: 'stop-1', projectKey: 'project:a', sessionId }
    expect(await dispatch('sessions.stop', stop)).toEqual({ status: 'stopped' })
    await restart()

    expect(await readReply(sessionId)).toEqual(reply)
    expect(await read(sessionId)).toMatchObject({
      state: 'ended',
      startedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
      cost: { micros: 400_000, isComplete: true },
      newestTurn: { outcome: 'completed', operationId: CHAT.operationId }
    })
    saveConversation()
    expect(await goOn(sessionId)).toMatchObject({ status: 'continued' })
  })

  it('answers all of a long reply up to its limit, and says when it cut one', async () => {
    const sessionId = await running(undefined)
    const whole = 'é'.repeat(MAX_CHAT_REPLY_BYTES / 2)
    await answer(sessionId, 'turn-1', whole)
    expect(await readReply(sessionId)).toMatchObject({ reply: { text: whole, isComplete: true } })

    await answer(sessionId, 'turn-2', `a${whole}`)
    expect(await readReply(sessionId)).toMatchObject({
      reply: { text: `a${whole.slice(1)}`, isComplete: false, outcome: 'completed' }
    })
  })

  it('answers nothing while the agent works or when it wrote nothing', async () => {
    const sessionId = await running(undefined)
    expect(await readReply(sessionId)).toEqual({ found: true, reply: null })
    expect((await read(sessionId)).newestTurn).toBeNull()
    await answer(sessionId, 'turn-1', 'First.')

    saveConversation()
    await goOn(sessionId)
    await taken(2)
    const opened = await openTurn(sessionId, 'turn-2')
    expect(await readReply(sessionId)).toEqual({ found: true, reply: null })
    expect((await read(sessionId)).newestTurn).toEqual({
      operationId: 'repair-1',
      outcome: 'running',
      finishedAt: null,
      model: null
    })
    await turn(sessionId, 'turn-2', { ...opened, ...DONE })
    expect(await readReply(sessionId)).toEqual({ found: true, reply: null })
  })

  it('tells the reply to a person from the one to the plugin', async () => {
    const sessionId = await running(undefined)
    await answer(sessionId, 'turn-1', 'For the plugin.')
    await write(sessionId, 'And you?')
    await taken(2)
    await answer(sessionId, 'turn-2', 'For the person.')

    expect(await readReply(sessionId)).toMatchObject({
      reply: { text: 'For the person.', operationId: null }
    })
  })

  it.each([
    { end: { outcome: 'failure' }, outcome: 'failed', isComplete: false },
    { end: { outcome: 'cancellation' }, outcome: 'interrupted', isComplete: false },
    { end: { state: 'interrupted' }, outcome: 'interrupted', isComplete: false },
    { end: {}, outcome: 'unknown', isComplete: true },
    { end: { state: 'from-a-newer-quirky' }, outcome: 'unknown', isComplete: true }
  ])('never calls a turn that ended with $end a success', async ({ end, outcome, isComplete }) => {
    const sessionId = await running(undefined)
    await answer(sessionId, 'turn-1', 'Looking at it.', { completedAt: DONE.completedAt, ...end })

    expect(await readReply(sessionId)).toMatchObject({ reply: { outcome, isComplete } })
    expect((await read(sessionId)).newestTurn).toMatchObject({ outcome })
  })
})

describe('a project the owner takes back while a call runs', () => {
  it.each([
    { method: 'sessions.readChat', input: {} },
    { method: 'sessions.readReply', input: {} },
    { method: 'sessions.continueChat', input: { operationId: 'repair-1', prompt: 'Go on' } }
  ] as const)('answers nothing of its chat to $method', async ({ method, input }) => {
    const sessionId = await running(undefined)
    await answer(sessionId, 'turn-1', 'No defects.')
    saveConversation()
    await goOn(sessionId)
    await taken(2)
    let projects = ['project:a']
    const answered = dispatch(method, { projectKey: 'project:a', sessionId, ...input }, plugin(), {
      grants: () => ({ 'lab.evaluations': projects })
    })
    projects = []

    await expect(answered).rejects.toThrow('scope_denied')
  })
})

describe('a message that never reached the agent', () => {
  it('is named, with the reason, when the agent could not start', async () => {
    rig.adapter.acquire.mockRejectedValue(new Error('No such program.'))
    const result = await start({})
    if (result.status !== 'started') {
      throw new Error(result.reason)
    }
    const { sessionId } = result
    await vi.waitFor(async () => expect((await read(sessionId)).state).toBe('ended'))

    expect(await read(sessionId)).toMatchObject({
      newestTurn: null,
      undelivered: { operationId: CHAT.operationId, reason: expect.stringMatching(/\S/) }
    })
    expect(await readReply(sessionId)).toEqual({ found: true, reply: null })
  })

  it('is the one of a later operation when that is the newest', async () => {
    const sessionId = await running(undefined)
    await answer(sessionId, 'turn-1', 'First.')
    expect((await read(sessionId)).undelivered).toBeNull()
    saveConversation()
    await rest(sessionId)
    rig.adapter.acquire.mockRejectedValue(new Error('No such program.'))

    await goOn(sessionId)

    await vi.waitFor(async () =>
      expect((await read(sessionId)).undelivered).toMatchObject({ operationId: 'repair-1' })
    )
    expect(await readReply(sessionId)).toMatchObject({ reply: { operationId: CHAT.operationId } })
  })
})
