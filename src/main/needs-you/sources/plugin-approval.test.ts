import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OwnerApprovalSubmitParams } from '../../../shared/plugins/owner-approvals'
import { PluginOwnerApprovalBroker } from '../../plugins/plugin-owner-approvals'
import { setNeedsYouLedger } from '../needs-you-ledger'
import {
  bindNeedsYouPluginApprovals,
  followPluginApprovalOwners,
  pluginApprovalAttention,
  type PluginApprovalOwners
} from './plugin-approval'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

const ASK: OwnerApprovalSubmitParams = {
  operationId: 'op-1',
  projectKey: 'project:p1',
  correlationId: 'corr-1',
  question: 'Ship the release?\nTwo checks are still running.',
  options: [
    { id: 'ship', label: 'Ship it' },
    { id: 'wait', label: 'Wait' }
  ]
}

function host() {
  const { ledger } = sourceTestLedger()
  setNeedsYouLedger(ledger)
  const dispatchMobileNotification = vi.fn()
  const runtime = {
    dispatchMobileNotification,
    listProjects: () => [],
    listFolderWorkspaces: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the port reads only these runtime members.
  const port = (broker: PluginOwnerApprovalBroker) =>
    pluginApprovalAttention(
      runtime as unknown as Parameters<typeof pluginApprovalAttention>[0],
      broker
    )
  return { ledger, runtime, port, dispatchMobileNotification }
}

afterEach(() => setNeedsYouLedger(null))

describe('plugin approvals in Needs you', () => {
  it('keeps the plugin’s own options answerable and alerts once across a host restart', async () => {
    const { ledger, port, dispatchMobileNotification } = host()
    const first = new PluginOwnerApprovalBroker()
    const before = await first.submit('lab.probe', ASK, port(first))
    const restarted = new PluginOwnerApprovalBroker()
    const after = await restarted.submit('lab.probe', ASK, port(restarted))

    expect(after.approvalId).toBe(before.approvalId)
    expect(ledger.snapshot()).toMatchObject([
      {
        kind: 'approval',
        answerShape: 'options',
        answerOptions: [
          { id: 'approve', label: 'Ship it' },
          { id: 'reject', label: 'Wait' }
        ],
        title: 'Ship the release?',
        context: 'Two checks are still running.',
        counted: true
      }
    ])
    expect(dispatchMobileNotification).toHaveBeenCalledTimes(1)
  })

  it('ends the item on withdraw, including one the plugin never resubmitted', async () => {
    const { ledger, port } = host()
    const first = new PluginOwnerApprovalBroker()
    await first.submit('lab.probe', ASK, port(first))
    const restarted = new PluginOwnerApprovalBroker()

    const result = await restarted.withdraw(
      'lab.probe',
      { projectKey: 'project:p1', correlationId: 'corr-1' },
      port(restarted)
    )

    expect(result).toEqual({ withdrawn: true })
    expect(ledger.snapshot()).toEqual([])
  })

  it('ends a plugin’s items when its owner disables it, not when its run merely stops', async () => {
    const { ledger, port } = host()
    const broker = new PluginOwnerApprovalBroker()
    const approvals = port(broker)
    await broker.submit('lab.probe', ASK, approvals)
    const disabled: string[] = []
    let changed = (): void => {}
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the follower reads only the key and consent fields.
    const plugin = {
      pluginKey: 'lab.probe',
      consentFingerprint: 'f1',
      manifest: {}
    } as NonNullable<ReturnType<PluginApprovalOwners['findValidPlugin']>>
    followPluginApprovalOwners(broker, {
      onChanged: (listener) => {
        changed = () => listener({ contentPacksChanged: true })
        return () => {}
      },
      findValidPlugin: () => plugin,
      getDiscovered: () => [],
      options: {
        isPluginSystemEnabled: () => true,
        getDisabledPlugins: () => disabled,
        getPluginConsents: () => ({ 'lab.probe': 'f1' })
      }
    })

    approvals.revokePlugin('lab.probe')
    expect(ledger.snapshot()).toHaveLength(1)

    disabled.push('lab.probe')
    changed()

    expect(ledger.snapshot()).toEqual([])
    expect(broker.changes('lab.probe', { projectKey: 'project:p1' }).items).toMatchObject([
      { state: 'expired', correlationId: 'corr-1' }
    ])
  })

  it('ends a persisted approval whose hold key no longer parses', () => {
    const { ledger, runtime } = host()
    ledger.record({
      kind: 'approval',
      source: { kind: 'gone', id: 'gone:local:offer:1' },
      originalText: 'Start work?',
      floor: null,
      blocked: true,
      informational: false,
      holdKey: 'gone:local:offer:1',
      directNotice: null
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: binding only keys a map by this object.
    bindNeedsYouPluginApprovals(
      runtime as unknown as Parameters<typeof bindNeedsYouPluginApprovals>[0],
      new PluginOwnerApprovalBroker()
    )

    expect(ledger.snapshot()).toEqual([])
    expect(ledger.recent(Date.now())).toMatchObject([{ resolution: { reason: 'source-gone' } }])
  })

  it('reads from the start for a cursor issued before a restart', async () => {
    const broker = new PluginOwnerApprovalBroker()
    await broker.submit('lab.probe', ASK)
    broker.resolve({ pluginKey: 'lab.probe', ...ASK, optionId: 'ship', actor: 'desktop' })

    const page = broker.changes('lab.probe', { projectKey: 'project:p1', cursor: 'deadbeef.900' })

    expect(page.items).toHaveLength(1)
  })
})
