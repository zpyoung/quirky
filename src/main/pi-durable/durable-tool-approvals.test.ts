import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginOwnerApprovalBroker } from '../plugins/plugin-owner-approvals'
import {
  PiDurableToolApprovals,
  piDurableApprovalCorrelationId,
  type PiDurableApprovalNeed
} from './durable-tool-approvals'
import { PiDurableToolReceipts, type PiDurableApprovalWait } from './durable-tool-receipts'

const PROJECT_KEY = 'folder:chat-workspace'
const DIGEST = 'a'.repeat(64)
const TASK_ID = '42'
const correlationId = piDurableApprovalCorrelationId({
  sessionId: 'one',
  taskId: TASK_ID,
  digest: DIGEST
})
/** What v2026.1231.0 asked the same write under. */
const earlierCorrelationId = `durable-write-${TASK_ID}-${DIGEST.slice(0, 16)}`

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quirky-tool-approvals-'))
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(directory, { recursive: true, force: true })
})

function need(expiresAt = Date.now() + 60_000, sessionId = 'one'): PiDurableApprovalNeed {
  return {
    sessionId,
    taskId: TASK_ID,
    tool: 'write_file',
    path: 'note.txt',
    digest: DIGEST,
    bytes: 12,
    expiresAt,
    scopeKey: 'scope-1',
    projectKey: PROJECT_KEY
  }
}

function harness(
  broker: PluginOwnerApprovalBroker,
  receipts = new PiDurableToolReceipts(directory)
) {
  const deliver = vi.fn(async (_need: PiDurableApprovalWait, _allow: boolean) => undefined)
  const approvals = new PiDurableToolApprovals(
    // SAFETY: the stub implements only the lane surface these paths touch.
    {
      apply: () => undefined,
      isRequestRow: (itemId: string, request: string) => itemId === request
    } as never,
    receipts,
    deliver,
    {
      submit: (params) => broker.submit('quirky.pi-durable', params),
      withdraw: (projectKey, corr) =>
        broker.withdraw('quirky.pi-durable', { projectKey, correlationId: corr }),
      changes: (projectKey, cursor) =>
        broker.changes('quirky.pi-durable', { projectKey, cursor, acknowledges: true }),
      acknowledge: (projectKey, deliveryIds) =>
        broker.acknowledge('quirky.pi-durable', projectKey, deliveryIds)
    }
  )
  return { approvals, deliver, receipts }
}

const statusOf = (broker: PluginOwnerApprovalBroker, id = correlationId) =>
  broker.status({ pluginKey: 'quirky.pi-durable', projectKey: PROJECT_KEY, correlationId: id })

function answerOnBroker(broker: PluginOwnerApprovalBroker, optionId: string, id = correlationId) {
  const subject = { pluginKey: 'quirky.pi-durable', projectKey: PROJECT_KEY, correlationId: id }
  const stored = broker.prepareAnswer({ ...subject, optionId, actor: 'phone' })
  if (!stored) {
    throw new Error('.setup: no pending broker approval')
  }
  const resolved = broker.resolve({ ...subject, optionId, actor: 'phone', stored })
  if (!resolved.ok) {
    throw new Error('setup: broker resolve refused')
  }
}

describe('PiDurableToolApprovals over the Needs You broker', () => {
  it('settles a phone answer once, records it before delivery, and acknowledges it', async () => {
    const broker = new PluginOwnerApprovalBroker()
    const { approvals, deliver, receipts } = harness(broker)
    approvals.need(need())
    answerOnBroker(broker, 'approve')
    approvals.ask()
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1))
    expect(deliver.mock.calls[0]?.[1]).toBe(true)
    expect(receipts.approval(TASK_ID, DIGEST)?.allow).toBe(true)
    const left = broker.changes('quirky.pi-durable', {
      projectKey: PROJECT_KEY,
      acknowledges: true
    })
    expect(left.items).toEqual([])
    approvals.ask()
    expect(deliver).toHaveBeenCalledTimes(1)
    const late = await approvals.respond(
      `tool-approval:${TASK_ID}`,
      { kind: 'option', optionId: 'reject' },
      async () => undefined
    )
    expect(late).toBe(false)
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('lets a chat answer win the race and withdraws the broker submission', async () => {
    const broker = new PluginOwnerApprovalBroker()
    const { approvals, deliver, receipts } = harness(broker)
    approvals.need(need())
    const answered = await approvals.respond(
      `tool-approval:${TASK_ID}`,
      { kind: 'option', optionId: 'approve' },
      async () => undefined
    )
    expect(answered).toBe(true)
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(receipts.approval(TASK_ID, DIGEST)?.allow).toBe(true)
    expect(
      broker.status({ pluginKey: 'quirky.pi-durable', projectKey: PROJECT_KEY, correlationId })
    ).toBe('resolved')
    approvals.ask()
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('redelivers a stored broker answer after a host restart without asking again', async () => {
    const broker = new PluginOwnerApprovalBroker()
    const first = harness(broker)
    first.approvals.need(need())
    answerOnBroker(broker, 'approve')
    // The host exits here: no poll ran, the worker was never told.
    expect(first.deliver).toHaveBeenCalledTimes(0)
    const second = harness(broker, new PiDurableToolReceipts(directory))
    second.approvals.need(need())
    await vi.waitFor(() => expect(second.deliver).toHaveBeenCalledTimes(1))
    expect(second.deliver.mock.calls[0]?.[1]).toBe(true)
    expect(second.receipts.approval(TASK_ID, DIGEST)?.allow).toBe(true)
    const left = broker.changes('quirky.pi-durable', {
      projectKey: PROJECT_KEY,
      acknowledges: true
    })
    expect(left.items).toEqual([])
  })

  it('delivers a broker rejection as a denial', async () => {
    const broker = new PluginOwnerApprovalBroker()
    const { approvals, deliver, receipts } = harness(broker)
    approvals.need(need())
    answerOnBroker(broker, 'reject')
    approvals.ask()
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1))
    expect(deliver.mock.calls[0]?.[1]).toBe(false)
    expect(receipts.approval(TASK_ID, DIGEST)?.allow).toBe(false)
  })

  it('never delivers an expired broker approval as an approval', async () => {
    const broker = new PluginOwnerApprovalBroker()
    const { approvals, deliver, receipts } = harness(broker)
    approvals.need(need(Date.now() - 1000))
    answerOnBroker(broker, 'approve')
    approvals.ask()
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1))
    expect(deliver.mock.calls[0]?.[1]).toBe(false)
    expect(receipts.approval(TASK_ID, DIGEST)?.allow).toBe(false)
  })

  it('withdraws the broker submission on stop, so no late answer lands', async () => {
    const broker = new PluginOwnerApprovalBroker()
    const { approvals, deliver } = harness(broker)
    approvals.need(need())
    approvals.withdrawAll()
    expect(
      broker.status({ pluginKey: 'quirky.pi-durable', projectKey: PROJECT_KEY, correlationId })
    ).toBe('resolved')
    expect(deliver).toHaveBeenCalledTimes(0)
  })

  it('honours an answer given in time that a restarted host first reads after the deadline', async () => {
    const broker = new PluginOwnerApprovalBroker()
    harness(broker).approvals.need(need())
    answerOnBroker(broker, 'approve')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 })

    const { approvals, deliver } = harness(broker)
    approvals.poll()

    await vi.waitFor(() => expect(broker.unconfirmedAnswerSubjects()).toEqual([]))
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ taskId: TASK_ID }), true)
    approvals.consume(TASK_ID, DIGEST, 'scope-1')
    expect(() => approvals.consume(TASK_ID, DIGEST, 'scope-1')).toThrow('already used')
  })

  it('keeps the chat answer and confirms a phone answer that crossed it', async () => {
    const broker = new PluginOwnerApprovalBroker()
    const { approvals, deliver, receipts } = harness(broker)
    approvals.need(need())

    await approvals.respond(
      `tool-approval:${TASK_ID}`,
      { kind: 'option', optionId: 'reject' },
      async () => {
        answerOnBroker(broker, 'approve')
        approvals.poll()
      }
    )

    await vi.waitFor(() => expect(broker.unconfirmedAnswerSubjects()).toEqual([]))
    expect(deliver.mock.calls.map(([, allow]) => allow)).toEqual([false])
    expect(receipts.approval(TASK_ID, DIGEST)?.allow).toBe(false)
  })

  it('finds an answer behind more settled questions than one page holds', async () => {
    const broker = new PluginOwnerApprovalBroker()
    for (let index = 0; index < 60; index += 1) {
      const id = `settled-${index}`
      const subject = { projectKey: PROJECT_KEY, correlationId: id }
      await broker.submit('quirky.pi-durable', { ...subject, operationId: id, question: id })
      await broker.withdraw('quirky.pi-durable', subject)
    }
    const { approvals, deliver } = harness(broker)
    approvals.need(need())
    answerOnBroker(broker, 'approve')
    approvals.poll()
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1))
  })

  it('asks about the same edit in two chats apart', async () => {
    const broker = new PluginOwnerApprovalBroker()
    const inChat = (name: string) => {
      mkdirSync(join(directory, name))
      const chat = harness(broker, new PiDurableToolReceipts(join(directory, name)))
      chat.approvals.need(need(undefined, name))
      return chat
    }
    const [one, two] = [inChat('one'), inChat('two')]
    expect(broker.pendingPluginKeys()).toHaveLength(2)
    answerOnBroker(broker, 'approve')
    one.approvals.poll()
    two.approvals.poll()

    await vi.waitFor(() => expect(broker.unconfirmedAnswerSubjects()).toEqual([]))
    expect(one.receipts.approval(TASK_ID, DIGEST)?.allow).toBe(true)
    expect(two.receipts.approval(TASK_ID, DIGEST)).toBeNull()
    expect(broker.pendingPluginKeys()).toHaveLength(1)
  })

  it('lets an answer that crossed a stop approve nothing', async () => {
    const broker = new PluginOwnerApprovalBroker()
    const { approvals, deliver, receipts } = harness(broker)
    approvals.need(need())
    answerOnBroker(broker, 'approve')
    approvals.withdrawAll()
    approvals.poll()

    expect(broker.unconfirmedAnswerSubjects()).toEqual([])
    expect(deliver).not.toHaveBeenCalled()
    expect(receipts.approval(TASK_ID, DIGEST)).toBeNull()
  })

  it('withdraws on stop what was asked before the host restarted', async () => {
    const broker = new PluginOwnerApprovalBroker()
    harness(broker).approvals.need(need())
    harness(broker).approvals.withdrawAll()
    expect(statusOf(broker)).toBe('resolved')
  })

  it('takes over a question that an earlier release asked', async () => {
    const earlier = {
      projectKey: PROJECT_KEY,
      correlationId: earlierCorrelationId,
      operationId: earlierCorrelationId,
      question: 'Apply this edit?',
      options: [{ id: 'approve', label: 'Approve this edit' }]
    }
    const open = new PluginOwnerApprovalBroker()
    await open.submit('quirky.pi-durable', earlier)
    harness(open).approvals.need(need())
    await vi.waitFor(() => expect(statusOf(open, earlierCorrelationId)).toBe('resolved'))
    expect(statusOf(open)).toBe('pending')

    const answered = new PluginOwnerApprovalBroker()
    await answered.submit('quirky.pi-durable', earlier)
    answerOnBroker(answered, 'approve', earlierCorrelationId)
    mkdirSync(join(directory, 'answered'))
    const chat = harness(answered, new PiDurableToolReceipts(join(directory, 'answered')))
    chat.approvals.need(need())
    await vi.waitFor(() => expect(answered.unconfirmedAnswerSubjects()).toEqual([]))
    expect(chat.deliver.mock.calls.map(([, allow]) => allow)).toEqual([true])
    expect(statusOf(answered)).toBe('unknown')
  })
})
