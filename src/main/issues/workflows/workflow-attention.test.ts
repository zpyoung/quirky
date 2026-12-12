import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHoldKey } from '../../../shared/avatar/avatar-hold-keys'
import type { NotificationDispatchRequest } from '../../../shared/notification-settings-types'
import { AvatarDatabase } from '../../avatar/avatar-database'
import { AvatarHold } from '../../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../../avatar/avatar-hold-persistence'
import { createAvatarStores } from '../../avatar/avatar-stores'
import { NeedsYouLedger } from '../../needs-you/needs-you-ledger'
import type { MobileNotificationDispatchEvent } from '../../runtime/runtime-mobile-notification-controller'
import {
  WorkflowAttention,
  holdKeyForSubject,
  type WorkflowAttentionHost
} from './workflow-attention'
import {
  bugFixAt,
  hotBugs,
  workflowHarness,
  type WorkflowHarness
} from './workflow-engine-fixtures'
import type { AttentionSubject } from './workflow-launch-ports'

type HostOptions = {
  ledger: WorkflowAttentionHost['ledger']
  delivery: boolean
}

function newLedger(): NeedsYouLedger {
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  const persistence = createInboxStoreHoldPersistence(stores.inbox)
  const hold = new AvatarHold({
    hostId: 'local',
    persistence,
    deliver: async () => true,
    hasReceipt: () => false,
    warn: () => {}
  })
  hold.start()
  return new NeedsYouLedger({ hold, persistence, hostId: 'local' })
}

function attentionOn(options: HostOptions, stepFlag: (runId: string, stepId: string) => boolean) {
  const desktop: NotificationDispatchRequest[] = []
  const mobile: MobileNotificationDispatchEvent[] = []
  const warnings: string[] = []
  const host: WorkflowAttentionHost = {
    hostId: 'local',
    ledger: options.ledger,
    delivery: () =>
      options.delivery
        ? {
            dispatch: (request) => {
              desktop.push(request)
              return { delivered: true }
            }
          }
        : null,
    dispatchMobile: (event) => {
      mobile.push(event)
    },
    stepNeedsAttention: stepFlag,
    now: () => 1_800_000_000_000,
    warn: (message) => {
      warnings.push(message)
    }
  }
  return { attention: new WorkflowAttention(host), desktop, mobile, warnings }
}

const OFFER: AttentionSubject = { kind: 'offer', offerId: 'wfo_1' }
const REVISION: AttentionSubject = {
  kind: 'revision',
  workflowUid: 'wf_1',
  rev: 4,
  contentHash: 'abc123'
}
const ASK = {
  title: 'Worktree run · bug-fix',
  text: 'Workflow "Hot bugs" wants to start work on QRK-1',
  projectLabel: 'QRK',
  issueId: 'QRK-1'
}

describe('Needs you items for workflow approvals', () => {
  let ledger: NeedsYouLedger
  let h: WorkflowHarness

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    ledger = newLedger()
    h = workflowHarness({ bind: false })
  })
  afterEach(() => {
    ledger.dispose()
    vi.useRealTimers()
  })

  function bindReal(options: Partial<HostOptions> = {}) {
    const flag = (runId: string, stepId: string): boolean =>
      Boolean(
        h.store
          .connection()
          .prepare('SELECT needs_attention FROM workflow_steps WHERE run_id = ? AND step_id = ?')
          .get(runId, stepId)?.needs_attention
      )
    const wired = attentionOn({ ledger: () => ledger, delivery: true, ...options }, flag)
    h.engine.bindPorts({ ...h.ports, attention: wired.attention })
    return wired
  }

  it('raises one blocking approval named by the offer, and announces it itself', async () => {
    const { desktop } = bindReal()
    h.saveWorkflow(hotBugs())

    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()

    const offer = h.engine.runSummary(h.runOf(issue.id).id).offer
    const [item] = ledger.snapshot()
    expect(ledger.snapshot()).toHaveLength(1)
    expect(item).toMatchObject({
      kind: 'approval',
      blocked: true,
      informational: false,
      group: 'blocking',
      answerShape: 'approve-reject',
      source: { kind: 'issue-workflow' }
    })
    expect(parseHoldKey(item.holdKey)).toEqual({
      kind: 'issue-workflow',
      hostId: 'local',
      subject: { type: 'offer', offerId: offer?.id }
    })
    expect(desktop).toMatchObject([
      { source: 'needs-you', holdKey: item.holdKey, attentionKey: item.holdKey }
    ])
  })

  it('ends the card when the offer is approved from anywhere else', async () => {
    bindReal()
    h.saveWorkflow(hotBugs())
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()

    await h.approve(h.runOf(issue.id).id)

    expect(ledger.snapshot()).toEqual([])
    expect(ledger.recent(h.now())).toMatchObject([{ resolution: { answerLabel: 'Approved' } }])
  })

  it('gives a changed plan a new card instead of editing the old one', async () => {
    bindReal()
    h.saveWorkflow(hotBugs())
    const issue = await h.fileIssue('Lock leak', { priority: 'urgent' })
    await h.settle()
    const [before] = ledger.snapshot()

    h.changePipeline(bugFixAt('rev 2'))
    await h.settle()

    const [after] = ledger.snapshot()
    expect(ledger.snapshot()).toHaveLength(1)
    expect(after.holdKey).not.toBe(before.holdKey)
    expect(ledger.get(before.id)?.state).toBe('resolved')
    expect(parseHoldKey(after.holdKey)).toMatchObject({
      subject: { type: 'offer', offerId: h.engine.runSummary(h.runOf(issue.id).id).offer?.id }
    })
  })

  it('raises a card for a proposed revision that names the exact text', () => {
    const { attention } = attentionOn({ ledger: () => ledger, delivery: true }, () => false)

    attention.request({ subject: REVISION, ...ASK, issueId: null })

    const [item] = ledger.snapshot()
    expect(item.holdKey).toBe(holdKeyForSubject('local', REVISION))
    expect(parseHoldKey(item.holdKey)).toMatchObject({
      subject: { type: 'revision', workflowUid: 'wf_1', rev: 4, contentHash: 'abc123' }
    })
    expect(item.answerOptions?.map((option) => option.id)).toEqual(['approve', 'reject'])
  })

  it.each(['direct', 'held', null] as const)(
    'announces an offer and a proposal when the ledger is %s',
    (answer) => {
      const recorded: string[] = []
      const { attention, desktop } = attentionOn(
        {
          ledger: () =>
            answer === null
              ? null
              : {
                  record: (input) => {
                    recorded.push(input.holdKey)
                    return answer
                  },
                  resolve: () => {},
                  snapshot: () => [],
                  openItemForHoldKey: () => null
                },
          delivery: true
        },
        () => false
      )

      attention.request({ subject: OFFER, ...ASK })
      attention.request({ subject: REVISION, ...ASK, issueId: null })

      expect(desktop.map((request) => request.attentionKey)).toEqual([
        holdKeyForSubject('local', OFFER),
        holdKeyForSubject('local', REVISION)
      ])
      expect(recorded).toHaveLength(answer === null ? 0 : 2)
    }
  )

  it('tells paired phones directly when the desktop has no delivery service', () => {
    const { attention, desktop, mobile } = attentionOn(
      { ledger: () => ledger, delivery: false },
      () => false
    )

    attention.request({ subject: OFFER, ...ASK })

    const [item] = ledger.snapshot()
    expect(desktop).toEqual([])
    expect(mobile).toMatchObject([{ attentionKey: item.holdKey, needsYouItemId: item.id }])
  })

  it('keeps going when the ledger throws', () => {
    const { attention, desktop, warnings } = attentionOn(
      {
        ledger: () => ({
          record: () => {
            throw new Error('inbox is locked')
          },
          resolve: () => {},
          snapshot: () => [],
          openItemForHoldKey: () => null
        }),
        delivery: true
      },
      () => false
    )

    attention.request({ subject: OFFER, ...ASK })

    expect(warnings).toEqual(['could not record a Needs you item'])
    expect(desktop).toHaveLength(1)
  })

  it('takes a card down with the outcome of its subject', () => {
    const { attention } = attentionOn({ ledger: () => ledger, delivery: true }, () => false)
    attention.request({ subject: OFFER, ...ASK })
    attention.request({ subject: REVISION, ...ASK, issueId: null })

    attention.resolve(OFFER, 'superseded')
    attention.resolve(REVISION, 'dismissed')

    expect(ledger.snapshot()).toEqual([])
    expect(ledger.recent(1_800_000_000_000).map((item) => item.resolution?.reason)).toEqual(
      expect.arrayContaining(['withdrawn', 'answered'])
    )
  })

  it('keeps a stuck pipeline active and blocking, lists it in Needs you, and clears it when it recovers', async () => {
    const { desktop, mobile, attention } = bindReal()
    h.saveWorkflow(hotBugs({ approval: 'auto' }))
    const first = await h.fileIssue('First', { priority: 'urgent' })
    await h.settle()
    const second = await h.fileIssue('Second', { priority: 'urgent' })
    await h.settle()
    const firstRun = h.runOf(first.id)

    h.endWork(firstRun.id, { state: 'running', attention: 'the orchestrator is unresponsive' })
    await h.settle()

    expect(h.detail(firstRun.id)).toMatchObject({
      state: 'active',
      needsAttention: 'stuck-pipeline'
    })
    expect(h.runOf(second.id).state).toBe('queued')
    const [update] = ledger.snapshot()
    expect(update).toMatchObject({ group: 'update', blocked: false, informational: true })
    expect(parseHoldKey(update.holdKey)).toEqual({
      kind: 'issue-workflow',
      hostId: 'local',
      subject: { type: 'attention', runId: firstRun.id, stepId: 'fix' }
    })
    expect(desktop).toMatchObject([{ attentionKey: `stuck:${firstRun.id}:fix` }])
    expect(mobile).toMatchObject([{ attentionKey: `stuck:${firstRun.id}:fix` }])

    h.endWork(firstRun.id, { state: 'running', attention: null })
    await h.settle()
    attention.reconcileNeedsAttention()

    expect(h.detail(firstRun.id).needsAttention).toBeNull()
    expect(ledger.snapshot()).toEqual([])
  })

  it('sends each notification to the places it names, once per place', () => {
    const { attention, desktop, mobile } = attentionOn(
      { ledger: () => ledger, delivery: true },
      () => false
    )

    attention.notify({ title: 'Hot bugs paused', body: 'Three failures', to: ['desktop'] })
    attention.notify({ title: 'Hot bugs', body: 'Done', to: ['mobile'], attentionKey: 'k1' })
    attention.notify({ title: 'Both', body: 'Both', to: ['desktop', 'mobile'], attentionKey: 'k2' })

    expect(desktop.map((request) => request.title)).toEqual(['Hot bugs paused', 'Both'])
    expect(mobile.map((event) => event.title)).toEqual(['Hot bugs', 'Both'])
    expect(desktop.at(-1)?.mobileDeliveredByHost).toBe(true)
    expect(ledger.snapshot()).toEqual([])
  })
})
