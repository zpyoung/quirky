// A consulted Antigravity peer that is refused a write and then ends its turn without a message,
// run through the real ACP adapter, the real peer turn runner and the real consult service.

import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  closeProviderTimelineRigs,
  SESSION
} from '../native-chat/agent-session-timeline/provider-timeline-assembler-test-support'
import { installConsultPeerSource } from '../native-chat/consult-peer-session-gate'
import {
  createConsultRig,
  LEAD,
  location,
  type ConsultRig
} from '../native-chat/consult/consult-service.test-support'
import {
  createConsultService,
  type HostConsultService
} from '../native-chat/consult/consult-service'
import type { SavedPeer } from '../../shared/consult/consult-saved-peer'
import {
  openAcpAdapterRig,
  PROVIDER_SESSION,
  waitFor,
  type AcpAdapterRig
} from './acp-structured-adapter.test-support'
import { ANTIGRAVITY_LAUNCH_SPEC } from './acp-launch-specs'
import type { FakeFrame } from './acp-scripted-agent.test-support'

const NEON: SavedPeer = {
  id: 'neon-id',
  name: 'neon',
  agent: 'antigravity',
  model: 'gemini-3',
  effort: null,
  color: null
}
const OPTIONS = [
  { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }
]
const ALLOWED = { result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } }
const REFUSED = { result: { outcome: { outcome: 'selected', optionId: 'reject-once' } } }
const PROMPT_META = z.object({ _meta: z.record(z.string(), z.unknown()).optional() })
const REFUSAL_WORDS = /denied|refus|reject|permission|read-only/i

const lead = { kind: 'agent' as const, sessionId: LEAD }
const editCall = { kind: 'edit', locations: [{ path: '/workspace/project/src/app.ts' }] }

type Composed = {
  acp: AcpAdapterRig
  rig: ConsultRig
  service: HostConsultService
  consultId: string
  prompt: FakeFrame
}

/** A lead consult of `neon` whose turn runs on a real adapter over inert stdio. */
async function consultNeon(): Promise<Composed> {
  const acp = await openAcpAdapterRig({ spec: ANTIGRAVITY_LAUNCH_SPEC })
  await acp.acquire()
  const rig = createConsultRig({ savedPeers: [NEON] })
  rig.ports.createPeer = async ({ peerOf, workspaceId }) => {
    rig.addRecord(SESSION, { peerOf, location: location({ workspaceId }) })
    return { ok: true, sessionId: SESSION }
  }
  rig.ports.turns = {
    ...rig.ports.turns,
    sendTurn: async ({ sessionId, turn }) => {
      const clientMessageId = turn.operationId
      await acp.adapter.dispatch({ sessionId, clientMessageId, body: turn.body, fence: 1 })
      return { kind: 'sent', clientMessageId, submission: undefined }
    },
    subscribe: async ({ emit }) => {
      const timer = setInterval(() => emit(undefined), 5)
      return () => clearInterval(timer)
    },
    journalSnapshot: async () => ({
      items: await acp.rig.rows(),
      submissions: acp.rig.journal.submissions()
    })
  }
  installConsultPeerSource((sessionId) => rig.records.get(sessionId)?.peerOf)
  const service = createConsultService(rig.ports)
  const started = await service.start(
    {
      envelope: {
        sessionId: LEAD,
        clientOperationId: 'op-1',
        expectedRuntimeFence: 1,
        payloadFingerprint: ''
      },
      leadSessionId: LEAD,
      peers: [{ kind: 'name', name: 'neon' }],
      brief: 'Is the cache key stable?'
    },
    lead
  )
  if (!started.ok) {
    throw new Error(started.reason)
  }
  const prompt = await acp.frame('session/prompt')
  return { acp, rig, service, consultId: started.consultId, prompt }
}

function permission(acp: AcpAdapterRig, id: number, toolCall: Record<string, unknown>) {
  return acp.child().agent.request(id, 'session/request_permission', {
    sessionId: PROVIDER_SESSION,
    toolCall: { toolCallId: `call-${id}`, title: 'Tool', ...toolCall },
    options: OPTIONS
  })
}

function endTurn({ acp, prompt }: Composed, text?: string): void {
  const { agent } = acp.child()
  if (text !== undefined) {
    agent.notify('session/update', {
      sessionId: PROVIDER_SESSION,
      _meta: PROMPT_META.parse(prompt.params)._meta,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
    })
  }
  agent.reply(prompt, { stopReason: 'end_turn' })
}

async function waitForLead({ service, consultId }: Composed) {
  return service.wait({ consultId, chunkMs: 4_000 }, lead)
}

afterEach(async () => {
  installConsultPeerSource(null)
  await closeProviderTimelineRigs()
})

describe('a consulted Antigravity peer that ends its turn without a message', () => {
  it('fails as no reply after a refused write, without a prompt or a denial story', async () => {
    const run = await consultNeon()

    expect(await permission(run.acp, 3, editCall)).toMatchObject(REFUSED)
    endTurn(run)

    expect(await waitForLead(run)).toMatchObject({
      ok: true,
      status: 'done',
      replies: [{ peer: 'neon', state: 'failed', reply: null, failure: 'neon failed: no reply' }]
    })
    const [card] = run.rig.cards()
    expect(card).toMatchObject({ state: 'failed', reply: null, failure: { reason: 'no-reply' } })
    expect(card?.failure?.detail).not.toMatch(REFUSAL_WORDS)
    expect(run.acp.sent('session/prompt')).toHaveLength(1)
    expect(run.rig.leadSends).toEqual([])
  })

  it('still reads, and keeps a valid reply written after a refusal', async () => {
    const run = await consultNeon()

    expect(
      await permission(run.acp, 3, { kind: 'read', locations: [{ path: '/workspace/a.ts' }] })
    ).toMatchObject(ALLOWED)
    expect(await permission(run.acp, 4, editCall)).toMatchObject(REFUSED)
    endTurn(run, 'Stable: the key hashes the sorted inputs.')

    expect(await waitForLead(run)).toMatchObject({
      ok: true,
      status: 'done',
      replies: [
        {
          peer: 'neon',
          state: 'replied',
          reply: 'Stable: the key hashes the sorted inputs.',
          failure: null
        }
      ]
    })
  })

  it('tells no denial story when nothing was refused', async () => {
    const run = await consultNeon()

    endTurn(run)

    expect(await waitForLead(run)).toMatchObject({
      ok: true,
      replies: [{ state: 'failed', reply: null, failure: 'neon failed: no reply' }]
    })
    const [card] = run.rig.cards()
    expect(card?.failure?.reason).toBe('no-reply')
    expect(card?.failure?.detail).not.toMatch(REFUSAL_WORDS)
  })

  it('shows its outcome only to the lead that asked', async () => {
    const run = await consultNeon()
    run.rig.addRecord('other-lead', {})
    endTurn(run)
    await waitFor(() => expect(run.rig.cards()[0]?.state).toBe('failed'))

    const foreign = await run.service.wait(
      { consultId: run.consultId, chunkMs: 5 },
      { kind: 'agent', sessionId: 'other-lead' }
    )
    const owner = await run.service.wait(
      { consultId: run.consultId, chunkMs: 5 },
      { kind: 'owner' }
    )

    expect(foreign).toMatchObject({ ok: false, reason: 'conflict' })
    expect(owner).toMatchObject({ ok: false, reason: 'conflict' })
    expect((await run.rig.ports.journal('other-lead')).snapshot().items).toEqual([])
  })
})
