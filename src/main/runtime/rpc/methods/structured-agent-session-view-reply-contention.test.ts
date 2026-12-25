import '../unused-default-rpc-methods.test-fixture'
// An answer to a decision card against everything that can reach the card at the same time: a second
// press, another device, the agent that asked, and a phone whose pairing is gone.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INTERACTIVE_VIEW_EXAMPLES } from '../../../../shared/view-spec/view-spec-catalog-interaction'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import {
  createQueuedMessageTestRig,
  eventually,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { devicePrincipalOf } from '../../device-principal'
import { DeviceRegistry } from '../../device-registry'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { QuirkyRuntimeRpcServer } from '../../runtime-rpc'
import type { AuthenticatedMobileSocket } from '../mobile-socket-wiring'
import { STRUCTURED_AGENT_SESSION_VIEW_METHODS } from './structured-agent-session-view'
import {
  journaledViews,
  openView,
  PHONE_OWNER,
  replyToView,
  viewFailure,
  viewOperationId,
  viewReplyParams,
  writeView
} from './structured-agent-session-view-calls.test-fixture'

const DECISION = INTERACTIVE_VIEW_EXAMPLES.action
const KEEP_TEXT = 'My answer to "Shrink the login bundle": Keep it'

let rig: QueuedMessageTestRig

beforeEach(async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  setStructuredAgentSessionHost(rig.host)
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
})

const press = (viewId: string, actionId = 'keep') => ({
  viewId,
  expectedVersion: 1,
  actionId,
  values: {}
})

function deliveredAnswers(): string[] {
  return rig.dispatch.mock.calls
    .map(([{ body }]) =>
      body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
    )
    .filter((text) => text.startsWith('My answer to'))
}

describe('an answer that waits behind a running turn', () => {
  it('is one card, however many presses and devices sent it at once', async () => {
    const viewId = await openView(DECISION)
    await rig.workingSend()
    const operationId = viewOperationId()

    const results = await Promise.all([
      replyToView(press(viewId), { operationId }),
      replyToView(press(viewId), { operationId }),
      replyToView(press(viewId), { as: PHONE_OWNER })
    ])

    const [won, ...alsoWon] = results.filter((each) => each.ok && !each.replayed)
    expect(alsoWon).toEqual([])
    expect(results.map((each) => each.reply)).toEqual(results.map(() => won?.reply))
    expect(results.map((each) => each.delivery)).toEqual(['queued', 'queued', 'queued'])
    expect(await rig.drafts()).toEqual([{ messageId: won?.reply?.messageId, state: 'waiting' }])
  })

  it('is sent as the person gave it, whatever the agent does to the card meanwhile', async () => {
    const viewId = await openView(DECISION)
    const working = await rig.workingSend()
    await replyToView(press(viewId))
    const answered = await journaledViews(rig.host)
    const newer = { ...DECISION, title: 'Newer' }

    const late = await Promise.all(
      [
        writeView('update', { viewId, spec: newer, expectedVersion: 2 }),
        writeView('patch', {
          viewId,
          patch: { ops: [{ op: 'replace', path: '/title', value: 'Newer' }] },
          expectedVersion: 2
        }),
        writeView('close', { viewId, expectedVersion: 2 })
      ].map(viewFailure)
    )

    expect(late.map((each) => each.code)).toEqual(['answered', 'answered', 'answered'])
    expect(await journaledViews(rig.host)).toEqual(answered)
    expect(await rig.drafts()).toHaveLength(1)
    await rig.settleAccepted(working, 'working')
    await eventually(() => expect(deliveredAnswers()).toEqual([KEEP_TEXT]))
  })
})

describe('a phone over its paired connection', () => {
  function pairedPhone() {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch and view.reply read only these members of the runtime.
    const runtime = {
      configureNotificationDismissalStore: () => {},
      getRuntimeId: () => 'test-runtime',
      ensureStructuredAgentSessionHost: vi.fn(async () => undefined)
    } as unknown as QuirkyRuntimeService
    const server = new QuirkyRuntimeRpcServer({
      runtime,
      methods: STRUCTURED_AGENT_SESSION_VIEW_METHODS,
      userDataPath: rig.root,
      enableWebSocket: false
    })
    const registry = new DeviceRegistry(rig.root)
    server['deviceRegistry'] = registry
    const phone = registry.addDevice('Phone', 'mobile')
    const socket: AuthenticatedMobileSocket = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch only uses ws as a map key for abort registration.
      ws: {} as AuthenticatedMobileSocket['ws'],
      connectionId: 'connection-1',
      transcriptHashB64: null,
      device: { ...devicePrincipalOf(phone), deviceToken: phone.token },
      clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY],
      transport: { transport: 'direct' }
    }
    const reply = async (params: ReturnType<typeof viewReplyParams>): Promise<unknown> => {
      const replies: string[] = []
      await server['handleWebSocketMessage'](
        JSON.stringify({ id: 'reply', method: 'agentSession.view.reply', params }),
        (response) => replies.push(response),
        () => {},
        undefined,
        undefined,
        null,
        socket
      )
      return JSON.parse(replies.at(-1) ?? 'null')
    }
    return { reply, revoke: () => registry.removeDevice(phone.deviceId) }
  }

  it('answers while paired; once revoked it can neither answer nor read its answer back', async () => {
    const phone = pairedPhone()
    const given = viewReplyParams(press(await openView(DECISION)))
    const waiting = await openView(DECISION)
    expect(await phone.reply(given)).toMatchObject({ ok: true, result: { ok: true } })

    phone.revoke()
    const refused = [
      await phone.reply(given),
      await phone.reply(viewReplyParams(press(waiting, 'lazy-load')))
    ]

    for (const response of refused) {
      expect(response).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
      expect(JSON.stringify(response)).not.toContain('Keep it')
    }
    expect(
      (await journaledViews(rig.host)).map((view) => view.interaction?.reply?.actionId)
    ).toEqual(['keep', undefined])
    expect(await replyToView(press(waiting))).toMatchObject({ ok: true, replayed: false })
  })
})
