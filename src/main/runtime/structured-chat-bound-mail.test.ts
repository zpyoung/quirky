import './rpc/unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import { formatQuirkySessionAddress } from '../../shared/quirky-session-address'
import { testQuirkySessionId } from '../../shared/quirky-session-address-test-fixture'
import { idOf } from './rpc/orchestration-session-caller-test-fixture'
import {
  COORDINATOR,
  PEER_CHAT,
  WAIT,
  call,
  connectionFor,
  coordinatorRunAndTask,
  db,
  dispatcher,
  finishWorker,
  host,
  openChat,
  ptyPointer,
  request,
  runtime,
  sendUserMessage,
  turnText
} from './structured-chat-coordinator-mail-rig.test-fixture'

function check(sessionId: string, params: Record<string, unknown> = {}) {
  return dispatcher.dispatch(request('orchestration.check', params, { sessionId }))
}

function insertMail(runId: string, mailbox: string, subject: string) {
  return db.insertMessage({ from: 'term_worker', to: mailbox, runId, subject, type: 'status' })
}

async function observeTurn(
  sessionId: string,
  index: number,
  text: string,
  turnId = `turn-${index + 1}`
) {
  const chat = connectionFor(sessionId)
  await vi.waitFor(() => expect(chat.turns).toHaveLength(index + 1), WAIT)
  const turn = chat.turns[index]!
  expect(turnText(turn)).toBe(text)
  const notify = (method: string, params: unknown) => chat.handlers.onNotification?.(method, params)
  notify('turn/started', { turn: { id: turnId } })
  notify('item/completed', {
    item: {
      type: 'userMessage',
      id: `echo-${turn.clientUserMessageId}`,
      clientId: turn.clientUserMessageId,
      content: [{ type: 'text', text }]
    }
  })
  await host.flushStreamedEvents(sessionId)
  return async () => {
    notify('turn/completed', { turn: { id: turnId } })
    await host.flushStreamedEvents(sessionId)
  }
}

function expectUnreadIn(id: string, mailbox: string) {
  expect(db.getMessageById(id)).toMatchObject({ to_handle: mailbox, read: 0 })
}

const FENCED = { ok: false, error: { code: 'consumer_fenced' } }

async function parkCheck(sessionId: string, mailbox: string) {
  const waiter = vi.spyOn(runtime, 'waitForMessage')
  const pending = check(sessionId, { wait: true, timeoutMs: 3_000 })
  await vi.waitFor(() => expect(waiter).toHaveBeenCalledWith(mailbox, expect.anything()), WAIT)
  waiter.mockRestore()
  return { pending }
}

describe('structured turn mailbox audience', () => {
  it('holds the newly current Run’s pointer and fences a parked check after the original turn ends', async () => {
    const chat = await openChat(COORDINATOR)
    const { runId, taskId } = await coordinatorRunAndTask()
    const mailbox = `run:${runId}`
    await finishWorker(taskId)
    const endFirst = await observeTurn(COORDINATOR, 0, ptyPointer(mailbox))
    const next = idOf(
      (
        await call(
          'orchestration.runCreate',
          { objective: 'next turn' },
          { sessionId: COORDINATOR }
        )
      ).run
    )
    const nextMailbox = `run:${next}`
    const nextMail = insertMail(next, nextMailbox, 'next turn mail')

    await expect(check(COORDINATOR, { run: next })).resolves.toMatchObject(FENCED)
    await expect(check(COORDINATOR, { run: runId, peek: true })).resolves.toMatchObject({
      ok: true,
      result: { runId, count: 1, messages: [{ type: 'worker_done' }] }
    })
    await expect(check(COORDINATOR)).resolves.toMatchObject({
      ok: true,
      result: { runId, count: 1, messages: [{ type: 'worker_done' }] }
    })
    const { pending } = await parkCheck(COORDINATOR, mailbox)

    const send = vi.spyOn(host, 'send')
    runtime.notifyMessageArrived(nextMailbox, nextMail.type)
    await vi.waitFor(() => expect(send).toHaveBeenCalled(), WAIT)
    await Promise.allSettled(send.mock.results.map(({ value }) => value))
    send.mockRestore()
    expect(chat.turns).toHaveLength(1)
    expect(chat.steers).toEqual([])
    expect(db.getMessageById(nextMail.id)).toMatchObject({ read: 0, delivered_at: null })

    await endFirst()
    const endNext = await observeTurn(COORDINATOR, 1, ptyPointer(nextMailbox))
    const late = insertMail(runId, mailbox, 'late mail for the prior Run')
    runtime.notifyMessageArrived(mailbox, late.type)
    await expect(pending).resolves.toMatchObject(FENCED)
    expectUnreadIn(late.id, mailbox)
    await expect(check(COORDINATOR)).resolves.toMatchObject({
      ok: true,
      result: { runId: next, count: 1, messages: [{ id: nextMail.id }] }
    })
    await expect(check(COORDINATOR)).resolves.toMatchObject({
      ok: true,
      result: { runId: next, count: 0, messages: [] }
    })
    await expect(check(COORDINATOR, { run: runId })).resolves.toMatchObject(FENCED)
    await endNext()
    // run-create did not revoke the prior Run; explicit inspection is still authorized off-turn.
    await expect(check(COORDINATOR, { run: runId, peek: true })).resolves.toMatchObject({
      ok: true,
      result: { runId, count: 1, messages: [{ id: late.id }] }
    })
    expectUnreadIn(late.id, mailbox)
  })

  it('refuses the live former owner on run-use and leaves the batch for the new owner’s turn', async () => {
    await openChat(COORDINATOR)
    await openChat(PEER_CHAT)
    const { runId, taskId } = await coordinatorRunAndTask()
    const mailbox = `run:${runId}`
    await finishWorker(taskId)
    const endFirst = await observeTurn(COORDINATOR, 0, ptyPointer(mailbox))
    await expect(check(PEER_CHAT, { run: runId })).resolves.toMatchObject(FENCED)
    await expect(check(COORDINATOR)).resolves.toMatchObject({
      ok: true,
      result: { runId, count: 1 }
    })
    const { pending } = await parkCheck(COORDINATOR, mailbox)
    const before = db.getRun(runId)!.consumer_generation
    await call('orchestration.runUse', { id: runId }, { sessionId: PEER_CHAT })
    await expect(pending).resolves.toMatchObject(FENCED)
    expect(db.getRun(runId)?.consumer_generation).toBe(before + 1)

    const next = insertMail(runId, mailbox, 'successor owner only')
    runtime.notifyMessageArrived(mailbox, next.type)
    const endNext = await observeTurn(PEER_CHAT, 0, ptyPointer(mailbox), 'turn-2')
    const batch = db.getOrCreateRunDelivery({ runId, consumerGeneration: before + 1 })!
    await expect(check(COORDINATOR, { run: runId, ack: batch.delivery.id })).resolves.toMatchObject(
      FENCED
    )
    expectUnreadIn(next.id, mailbox)
    expect(db.getDeliveryRaw(batch.delivery.id)?.status).toBe('outstanding')
    await endFirst()

    await expect(check(PEER_CHAT, { run: runId })).resolves.toMatchObject({
      ok: true,
      result: { runId, count: 1, messages: [{ id: next.id }] }
    })
    await expect(check(PEER_CHAT)).resolves.toMatchObject({
      ok: true,
      result: { runId, count: 0, messages: [] }
    })
    await endNext()
  })

  it('does not switch a running Dispatch turn to another assignment on the same chat', async () => {
    await openChat(COORDINATOR)
    await openChat(PEER_CHAT)
    const { runId, taskId } = await coordinatorRunAndTask()
    const to = formatQuirkySessionAddress(testQuirkySessionId(PEER_CHAT))
    const first = idOf(
      (await call('orchestration.dispatch', { task: taskId, to }, { sessionId: COORDINATOR }))
        .dispatch
    )
    const mailbox = `dispatch:${first}`
    const initial = insertMail(runId, mailbox, 'first assignment')
    runtime.notifyMessageArrived(mailbox, initial.type)
    const endFirst = await observeTurn(PEER_CHAT, 0, ptyPointer(mailbox))
    await expect(check(PEER_CHAT)).resolves.toMatchObject({
      ok: true,
      result: { runId, dispatchId: first, count: 1, messages: [{ id: initial.id }] }
    })
    db.completeDispatch(first)

    const task = idOf(
      (await call('orchestration.taskCreate', { spec: 'new task' }, { sessionId: COORDINATOR }))
        .task
    )
    const second = idOf(
      (await call('orchestration.dispatch', { task, to }, { sessionId: COORDINATOR })).dispatch
    )
    const nextMailbox = `dispatch:${second}`
    const next = insertMail(runId, nextMailbox, 'second assignment')
    await expect(check(PEER_CHAT)).resolves.toMatchObject(FENCED)
    expectUnreadIn(next.id, nextMailbox)
    await endFirst()

    runtime.notifyMessageArrived(nextMailbox, next.type)
    const endNext = await observeTurn(PEER_CHAT, 1, ptyPointer(nextMailbox))
    await expect(check(PEER_CHAT)).resolves.toMatchObject({
      ok: true,
      result: { runId, dispatchId: second, count: 1, messages: [{ id: next.id }] }
    })
    await expect(check(PEER_CHAT)).resolves.toMatchObject({
      ok: true,
      result: { runId, dispatchId: second, count: 0, messages: [] }
    })
    await endNext()
  })

  it('does not let a parked Dispatch check consume after its turn ends, even with the same assignment', async () => {
    await openChat(COORDINATOR)
    await openChat(PEER_CHAT)
    const { runId, taskId } = await coordinatorRunAndTask()
    const to = formatQuirkySessionAddress(testQuirkySessionId(PEER_CHAT))
    const dispatchId = idOf(
      (await call('orchestration.dispatch', { task: taskId, to }, { sessionId: COORDINATOR }))
        .dispatch
    )
    const mailbox = `dispatch:${dispatchId}`
    const initial = insertMail(runId, mailbox, 'first turn')
    runtime.notifyMessageArrived(mailbox, initial.type)
    const endFirst = await observeTurn(PEER_CHAT, 0, ptyPointer(mailbox))
    await expect(check(PEER_CHAT)).resolves.toMatchObject({
      ok: true,
      result: { dispatchId, count: 1, messages: [{ id: initial.id }] }
    })
    const { pending } = await parkCheck(PEER_CHAT, mailbox)

    await endFirst()
    expect(await sendUserMessage(PEER_CHAT, 'continue the same assignment')).toMatchObject({
      ok: true
    })
    const endNext = await observeTurn(PEER_CHAT, 1, 'continue the same assignment')
    const late = insertMail(runId, mailbox, 'next turn')
    runtime.notifyMessageArrived(mailbox, late.type)
    await expect(pending).resolves.toMatchObject(FENCED)
    expectUnreadIn(late.id, mailbox)
    await expect(check(PEER_CHAT)).resolves.toMatchObject({
      ok: true,
      result: { runId, dispatchId, count: 1, messages: [{ id: late.id }] }
    })
    await endNext()
  })
})
