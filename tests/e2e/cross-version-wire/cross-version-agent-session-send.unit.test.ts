// A current client's `agentSession.send`, built by the outbox clients send from, against a real
// published release. The release's schema must take it and its admission must re-derive the
// fingerprint the client declared: a send it rejects, or digests differently and refuses as an
// operation conflict, loses the user's message.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-create-capabilities'
import { AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-runtime-capabilities'
import { sendMobileStructuredAgentSessionMessage } from '../../../mobile/src/session/mobile-structured-agent-session-send'
import { structuredAgentSessionHostSupport } from '../../../mobile/src/session/mobile-structured-agent-session-host-support'
import { MOBILE_RUNTIME_CLIENT_CAPABILITIES } from '../../../mobile/src/transport/mobile-runtime-client-capabilities'
import type { RpcResponse } from '../../../mobile/src/transport/types'
import { resolveBaselineReleaseRef } from './release-checkout'
import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../src/shared/protocol-version'
import { installableHost, structuredHostStub } from './structured-agent-session-host-fixture'
import {
  resetOperationIds,
  sendParams,
  SESSION,
  WORKSPACE
} from './structured-agent-session-surface-manifest'
import {
  loadAgentSessionWireBuild,
  WORKING_TREE,
  type AgentSessionWireBuild,
  type RpcReply,
  type SentMessage
} from './versioned-agent-session-wire'

// The first published release whose host advertises `agent-session.send-options.v1` (#27826).
const SEND_OPTIONS_RELEASE_REF = 'v1.4.228'

// Why: a cold CI run extracts the baseline checkout before the first pairing.
const SUITE_TIMEOUT_MS = 180_000

let current: AgentSessionWireBuild
let baseline: AgentSessionWireBuild

beforeAll(async () => {
  current = await loadAgentSessionWireBuild(WORKING_TREE)
  baseline = await loadAgentSessionWireBuild(resolveBaselineReleaseRef())
}, SUITE_TIMEOUT_MS)

async function send(
  build: AgentSessionWireBuild,
  params: unknown,
  clientKind: 'runtime' | 'mobile' = 'runtime'
): Promise<RpcReply[]> {
  const replies: RpcReply[] = []
  await build
    // Releases before the setting gate was dropped admit structured calls only with it on.
    .createDispatcher({
      getRuntimeId: () => 'runtime-1',
      getClientSettings: () => ({ experimentalStructuredNativeChat: true })
    })
    .dispatchStreaming(
      { id: 'request-send', authToken: 'cross-version-token', method: 'agentSession.send', params },
      (raw) => replies.push(JSON.parse(raw)),
      {
        clientKind,
        clientCapabilities:
          clientKind === 'mobile' ? MOBILE_RUNTIME_CLIENT_CAPABILITIES : current.capabilities
      }
    )
  return replies
}

describe('a current client sending a message', () => {
  it.each([
    ['a plain message', undefined],
    // `delivery` joins the operation fingerprint, so a builder that drops it is refused by a host
    // that digests it.
    ['a message held as a draft while a turn runs', 'queue-if-active' as const]
  ])('is accepted for %s, under the fingerprint each build re-derives', async (_case, delivery) => {
    // Anti-vacuous: the release must have the method, or there is no older host to send to.
    expect(baseline.methodNames).toContain('agentSession.send')
    // A release that predates the queue capability rejects `delivery`; its clients never send it.
    const sendsDelivery =
      delivery === undefined ||
      baseline.capabilities.includes(AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY)
    for (const build of sendsDelivery ? [current, baseline] : [current]) {
      resetOperationIds()
      const hostCalls = structuredHostStub(SESSION, WORKSPACE)
      await build.installStructuredHost(installableHost(hostCalls))
      try {
        const replies = await send(build, sendParams('hi', 1, delivery))
        expect(replies, `${build.label}: ${JSON.stringify(replies)}`).toMatchObject([{ ok: true }])
        expect(hostCalls.send, `${build.label}: the send reached the host`).toHaveBeenCalledTimes(1)
        const sent: SentMessage = hostCalls.send.mock.calls[0]?.[1]
        expect(sent.delivery, `${build.label}: delivery reached the host`).toBe(delivery)
        // Past the fingerprint check, admission stops at the journal this harness never opens.
        expect(await build.admitSend(sent), `${build.label}: send admission`).toMatchObject({
          ok: false,
          refusal: { details: { reason: 'sessionNotAttached' } }
        })
        // Negative control: proves the fingerprint check ran before admission reached the journal.
        const wrong = { ...sent.envelope, payloadFingerprint: '0'.repeat(64) }
        expect(await build.admitSend({ ...sent, envelope: wrong }), build.label).toMatchObject({
          refusal: { details: { reason: 'fingerprintMismatch' } }
        })
      } finally {
        await build.installStructuredHost(null)
      }
    }
  })
})

describe('a current client sending a message with its choices', () => {
  it(
    'is accepted, and the choices reach the host, on a host that advertises them',
    async () => {
      const release = await loadAgentSessionWireBuild(SEND_OPTIONS_RELEASE_REF)
      const options = { model: 'sonnet', effort: 'high' }
      for (const build of [current, release]) {
        expect(build.capabilities, build.label).toContain(
          AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY
        )
        resetOperationIds()
        const hostCalls = structuredHostStub(SESSION, WORKSPACE)
        await build.installStructuredHost(installableHost(hostCalls))
        try {
          const replies = await send(build, sendParams('hi', 1, undefined, options))
          expect(replies, `${build.label}: ${JSON.stringify(replies)}`).toMatchObject([
            { ok: true }
          ])
          const sent: SentMessage = hostCalls.send.mock.calls[0]?.[1]
          expect(sent.options, `${build.label}: choices reached the host`).toEqual(options)
          // `options` joins the operation fingerprint on both builds, so admission gets past it.
          expect(await build.admitSend(sent), `${build.label}: send admission`).toMatchObject({
            ok: false,
            refusal: { details: { reason: 'sessionNotAttached' } }
          })
        } finally {
          await build.installStructuredHost(null)
        }
      }
    },
    SUITE_TIMEOUT_MS
  )
})

it(
  'does not turn a phone’s Plan message into a Build send on the released host',
  async () => {
    const release = await loadAgentSessionWireBuild(SEND_OPTIONS_RELEASE_REF)
    expect(release.capabilities).toContain(AGENT_SESSION_SEND_OPTIONS_RUNTIME_CAPABILITY)
    expect(release.capabilities).not.toContain(AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY)
    expect(current.capabilities).toContain(AGENT_SESSION_INTERACTION_MODE_RUNTIME_CAPABILITY)
    for (const build of [current, release]) {
      const capabilities = structuredAgentSessionHostSupport(build.capabilities)
      const hostCalls = structuredHostStub(SESSION, WORKSPACE)
      const sendRequest = vi.fn(async (_method: string, params?: unknown): Promise<RpcResponse> => {
        const [reply] = await send(build, params, 'mobile')
        if (!reply?.ok) {
          throw new Error(`The paired send was refused by ${build.label}: ${reply?.error?.code}`)
        }
        return { ok: true, id: reply.id, result: reply.result }
      })
      const onError = vi.fn()
      await build.installStructuredHost(installableHost(hostCalls))
      try {
        const args = {
          client: { sendRequest },
          sessionId: SESSION,
          expectedRuntimeFence: 1,
          text: 'Summarize the choices',
          attachments: [],
          onError
        }
        const canPlan = capabilities.interactionMode && capabilities.sendOptions
        expect(
          await sendMobileStructuredAgentSessionMessage({
            ...args,
            planSend: canPlan ? 'supported' : 'unsupported',
            clientMessageId: 'phone-plan-send'
          })
        ).toBe(canPlan ? 'accepted' : 'rejected')
        if (canPlan) {
          expect(hostCalls.send).toHaveBeenCalledOnce()
          const sent: SentMessage = hostCalls.send.mock.calls[0]?.[1]
          expect(sent.options).toEqual({ interactionMode: 'plan' })
          expect(await build.admitSend(sent)).toMatchObject({
            ok: false,
            refusal: { details: { reason: 'sessionNotAttached' } }
          })
        } else {
          expect(onError).toHaveBeenCalledWith(expect.stringContaining('Your draft was not sent'))
          expect(sendRequest).not.toHaveBeenCalled()
          expect(
            await sendMobileStructuredAgentSessionMessage({
              ...args,
              clientMessageId: 'phone-build-send'
            })
          ).toBe('accepted')
          expect(hostCalls.send).toHaveBeenCalledOnce()
          const sent: SentMessage = hostCalls.send.mock.calls[0]?.[1]
          expect(sent.options).toBeUndefined()
        }
      } finally {
        await build.installStructuredHost(null)
      }
    }
  },
  SUITE_TIMEOUT_MS
)
