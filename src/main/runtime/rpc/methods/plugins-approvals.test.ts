import { afterEach, expect, it, vi } from 'vitest'
import { eraseRpcMethods, type RpcContext, type RpcMethod } from '../core'
import type { PluginService } from '../../../plugins/plugin-service'
import { PLUGIN_METHODS, setPluginServiceForRpc } from './plugins'
import { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RuntimeNotifier } from '../../runtime-notifier-contract'

const row = { pluginKey: 'lab.pibolt', subject: { kind: 'agent', id: 'pi-bolt' } }
const decision = {
  pluginKey: 'lab.pibolt',
  subject: { kind: 'agent', id: 'pi-bolt' },
  reviewedFingerprint: 'sha256-reviewed',
  decision: 'approve'
}

function method(name: string): RpcMethod {
  const found = eraseRpcMethods(PLUGIN_METHODS).find((entry) => entry.name === name)
  if (!found || 'stream' in found) {
    throw new Error(`missing ${name}`)
  }
  return found
}

const extensionRow = { pluginKey: 'lab.pibolt', subject: { kind: 'extension', id: 'pi-bolt' } }

function setup({ terminalAgent = false } = {}) {
  const approvals = { rows: vi.fn(async () => [row, extensionRow]), decide: vi.fn(async () => row) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the approval methods read only whenReady and approvals.
  setPluginServiceForRpc({ whenReady: async () => {}, approvals } as unknown as PluginService)
  const openPluginApproval = vi.fn(() => false)
  const runtime = {
    openPluginApproval,
    verifiedTerminalAgent: () => (terminalAgent ? { agent: 'claude' } : null)
  }
  const context = (extra: Partial<RpcContext> = {}): RpcContext => ({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the approval methods call only these two runtime members.
    runtime: runtime as unknown as RpcContext['runtime'],
    caller: { kind: 'local-cli' },
    ...extra
  })
  return { approvals, openPluginApproval, context }
}

afterEach(() => setPluginServiceForRpc(null))

it.each([
  ['a paired device', { caller: { kind: 'paired-device' as const, deviceId: 'phone' } }],
  ['the avatar', { caller: { kind: 'avatar' as const, sessionId: 's' } }],
  ['the desktop bridge', { caller: { kind: 'desktop' as const } }],
  ['an unidentified caller', { caller: undefined }],
  ['an agent chat', { orchestrationCompatibilityEvidence: { agentSessionId: 'session' } }]
])('refuses %s', async (_name, extra) => {
  const { approvals, openPluginApproval, context } = setup()
  await expect(method('plugins.approvals').handler(undefined, context(extra))).rejects.toThrow(
    'scope_denied'
  )
  await expect(method('plugins.decideApproval').handler(decision, context(extra))).rejects.toThrow(
    'scope_denied'
  )
  expect(approvals.decide).not.toHaveBeenCalled()
  expect(openPluginApproval).not.toHaveBeenCalled()
})

it('refuses a verified terminal agent', async () => {
  const { context } = setup({ terminalAgent: true })
  await expect(method('plugins.decideApproval').handler(decision, context())).rejects.toThrow(
    'scope_denied'
  )
})

function host({ headless = false } = {}) {
  const { approvals } = setup()
  const runtime = new QuirkyRuntimeService()
  if (headless) {
    runtime.declarePluginApprovalsHeadless()
  }
  const show = vi.fn()
  return {
    runtime,
    approvals,
    show,
    openWindow: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the approval request reaches this notifier.
      runtime.setNotifier({ openPluginApproval: show } as unknown as RuntimeNotifier),
    closeWindow: () => runtime.setNotifier(null),
    decide: (subject = decision.subject) =>
      method('plugins.decideApproval').handler(
        { ...decision, subject },
        { runtime, caller: { kind: 'local-cli' } }
      )
  }
}

const request = { pluginKey: 'lab.pibolt', subject: { kind: 'agent', id: 'pi-bolt' } }

it('decides nothing on a desktop with its window open, and asks there', async () => {
  const desktop = host()
  desktop.openWindow()
  await expect(desktop.decide()).resolves.toEqual({ kind: 'opened-in-app' })
  expect(desktop.show).toHaveBeenCalledWith(request)
  expect(desktop.approvals.decide).not.toHaveBeenCalled()
})

it('decides nothing on a desktop with no window, and keeps the request for the next one', async () => {
  const desktop = host()
  desktop.openWindow()
  desktop.closeWindow()
  await expect(desktop.decide()).resolves.toEqual({ kind: 'opened-in-app' })
  expect(desktop.approvals.decide).not.toHaveBeenCalled()
  expect(desktop.show).not.toHaveBeenCalled()
  desktop.openWindow()
  expect(desktop.runtime.takePendingPluginApproval()).toEqual(request)
  expect(desktop.runtime.takePendingPluginApproval()).toBeNull()
})

it('lists and decides agents on a headless host with no window, but never views', async () => {
  const serve = host({ headless: true })
  await expect(serve.decide()).resolves.toEqual({ kind: 'decided', row })
  await expect(serve.decide({ kind: 'view', id: 'board' })).rejects.toThrow(
    'plugin_approval_unavailable'
  )
  expect(serve.approvals.decide).toHaveBeenCalledOnce()
  expect(serve.runtime.takePendingPluginApproval()).toBeNull()
})

it('lists extensions only for a command line that knows them', async () => {
  const { context } = setup()
  const list = method('plugins.approvals')
  await expect(list.handler(undefined, context())).resolves.toEqual([row])
  await expect(list.handler({ extensions: true }, context())).resolves.toEqual([row, extensionRow])
})

it('decides an agent’s extension on a headless host with no window', async () => {
  const serve = host({ headless: true })
  await expect(serve.decide(extensionRow.subject)).resolves.toMatchObject({ kind: 'decided' })
})

it('decides nothing on a headless host while a window is open on it', async () => {
  const serve = host({ headless: true })
  serve.openWindow()
  await expect(serve.decide()).resolves.toEqual({ kind: 'opened-in-app' })
  expect(serve.approvals.decide).not.toHaveBeenCalled()
})
