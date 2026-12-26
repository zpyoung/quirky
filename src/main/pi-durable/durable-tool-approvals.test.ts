import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginOwnerApprovalBroker } from '../plugins/plugin-owner-approvals'
import { PiDurableToolApprovals, type PiDurableApprovalNeed } from './durable-tool-approvals'
import { PiDurableToolReceipts } from './durable-tool-receipts'

const PROJECT_KEY = 'folder:chat-workspace'
const DIGEST = 'a'.repeat(64)
const TASK_ID = '42'
const correlationId = `durable-write-${TASK_ID}-${DIGEST.slice(0, 16)}`

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quirky-tool-approvals-'))
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

function need(expiresAt = Date.now() + 60_000): PiDurableApprovalNeed {
  return {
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
  const deliver = vi.fn(async (_need: PiDurableApprovalNeed, _allow: boolean) => undefined)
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
      changes: (projectKey) =>
        broker.changes('quirky.pi-durable', { projectKey, acknowledges: true }),
      acknowledge: (projectKey, deliveryIds) =>
        broker.acknowledge('quirky.pi-durable', projectKey, deliveryIds)
    }
  )
  return { approvals, deliver, receipts }
}

function answerOnBroker(broker: PluginOwnerApprovalBroker, optionId: string) {
  const subject = { pluginKey: 'quirky.pi-durable', projectKey: PROJECT_KEY, correlationId }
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
})
