// What a loop pays for a chat's helpers and for a chat that goes on in its place, over the real chat
// host, consults, loop driver and databases. Only the agents are scripted.

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installHostConsults } from '../native-chat/consult/consult-runtime-wiring'
import {
  answer,
  costs,
  envelope,
  install,
  installPluginChatRig,
  openTurn,
  rig,
  running,
  saveConversation,
  runtime,
  turn,
  WORKTREE,
  write
} from '../plugins/plugin-chat-test-rig'
import {
  createStructuredAgentSessionId,
  structuredAgentSessionCreateParams
} from '../../shared/structured-agent-session-create'
import type { RpcContext } from '../runtime/rpc/core'
import { bindLoopNestedWork } from '../runtime/rpc/methods/fork-loops/service-binding'
import { handleStructuredAgentSessionCreate } from '../runtime/rpc/methods/structured-agent-session-create-handler'
import { STRUCTURED_AGENT_SESSION_FRESH_START_METHODS } from '../runtime/rpc/methods/structured-agent-session-fresh-start'
import { observeStructuredSession } from '../runtime/structured-worker-authority'
import { adaptiveLoop } from './loop-budget.test-support'
import { loopChatPayer } from './loop-chat-payer'
import { closeHarnessDatabases } from './loop-driver.test-support'
import { createNestedAgents } from './loop-nested-agents'
import { replacingChatOrigin, type NestedOrigin } from './loop-nested-start'
import { LOOP_AGENT, nestedHarnessWith } from './loop-nested-work.test-support'

installPluginChatRig()
afterEach(closeHarnessDatabases)

/** A running loop with a limit of $10, one of whose agents started a chat that has cost $0.40. */
async function loopWithChat() {
  await install()
  const workspace = join(rig.root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const h = nestedHarnessWith(
    { config: adaptiveLoop({ caps: { maxCostUsd: 10 } }) },
    createNestedAgents({
      runtime,
      tools: {},
      paneSession: () => null,
      findLaunch: () => undefined
    })
  )
  bindLoopNestedWork(runtime, h.work)
  Object.assign(rig.host.deps, {
    chatPayer: loopChatPayer(runtime),
    resolveWorkspacePath: async () => workspace
  })
  Object.assign(rig.host.deps.adapter, { contextStanding: () => ({ state: 'on' }) })
  await installHostConsults(runtime)
  await h.startTurn()
  const lead = await running(undefined)
  expect(await h.start(lead)).toBe('paid')
  await answer(lead, 'lead-1', 'Done')
  return { h, lead }
}

function ask(lead: string, fresh = false) {
  return rig.host.consults.start(
    {
      envelope: envelope(lead, 'agentSession.consultStart', {}),
      leadSessionId: lead,
      brief: 'Is it safe?',
      fresh,
      peers: [{ kind: 'ad-hoc', agent: 'codex', model: 'gpt-live', effort: null }]
    },
    { kind: 'agent', sessionId: lead }
  )
}

const peersOf = (lead: string) =>
  rig.store.listRecords().filter(({ peerOf }) => peerOf?.leadSessionId === lead)

/** Lets the newest message reach its agent. */
async function untilSent(send: () => Promise<unknown>): Promise<void> {
  const before = rig.adapter.dispatch.mock.calls.length
  expect(await send()).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(before + 1))
}

/** The session of a peer that the lead's agent asks, and that works on its answer. */
async function peerAtWork(lead: string): Promise<string> {
  await untilSent(() => ask(lead))
  const peer = peersOf(lead).at(-1)?.sessionId ?? ''
  await openTurn(peer, 'peer-1')
  return peer
}

const readAll = (h: Awaited<ReturnType<typeof loopWithChat>>['h']) =>
  h.work.refresh('loop-1', { readsAll: true })

/** A person presses Start fresh in this chat. */
async function goOnFresh(sessionId: string): Promise<string> {
  const context: RpcContext = { runtime, caller: { kind: 'desktop' } }
  const [preview, start] = STRUCTURED_AGENT_SESSION_FRESH_START_METHODS
  const seen = await preview.handler({ sessionId }, context)
  if (!seen.ok) {
    throw new Error(seen.reason)
  }
  const fields = { previewId: seen.previewId }
  const result = await start.handler(
    { envelope: envelope(sessionId, 'agentSession.freshStart', fields), ...fields },
    context
  )
  if (!result.ok) {
    throw new Error(result.reason)
  }
  return result.sessionId
}

const submissionsOf = async (sessionId: string) =>
  (await rig.host.journalSnapshot(sessionId)).submissions

it('counts what works for a chat with that chat, once, and never an unknown cost as nothing', async () => {
  const { h, lead } = await loopWithChat()
  const peer = await peerAtWork(lead)
  await readAll(h)
  expect(h.work.report('loop-1')).toMatchObject({ working: 1 })

  await answer(peer, 'peer-1', 'No', { outcome: 'success' })
  await readAll(h)
  h.state.clock += 11_000
  await readAll(h)
  expect(await h.start('other')).toContain("can't tell what")

  await turn(peer, 'peer-1', { outcome: 'success', ...costs(0.25) })
  await readAll(h)
  await readAll(h)
  expect(h.spentUsd()).toBeCloseTo(0.65)
  expect(h.nested.sessionsOf('loop-1')).toHaveLength(1)
  // the peer's own agents are the loop's too
  expect(await h.start('other', { ...LOOP_AGENT, paneKey: null, chatSessionId: peer })).toBe('paid')
  await h.service.shutdown()
})

it('starts nobody for a chat whose loop is paused, has nothing left or has ended', async () => {
  const { h, lead } = await loopWithChat()
  h.store.updateLoop('loop-1', { state: 'paused', pauseReason: 'user' })
  expect(await ask(lead)).toMatchObject({ ok: false, detail: expect.stringContaining('paused') })
  h.store.updateLoop('loop-1', { state: 'running', pauseReason: null })
  await turn(lead, 'lead-1', costs(10))
  expect(await ask(lead)).toMatchObject({
    ok: false,
    detail: expect.stringContaining('used up its cost limit')
  })
  h.work.stopRequested('loop-1')
  expect(await ask(lead)).toMatchObject({ ok: false, detail: expect.stringContaining('ended') })
  expect(peersOf(lead)).toEqual([])
  await h.service.shutdown()
})

it('stops who works for a chat with its loop, and says so when one may still run', async () => {
  const { h, lead } = await loopWithChat()
  const peer = await peerAtWork(lead)
  await answer(peer, 'peer-1', 'No')
  rig.adapter.closeSession.mockImplementation(async (sessionId) => sessionId !== peer)
  await h.service.stop('loop-1', 'now')
  await vi.waitFor(() => expect(h.work.report('loop-1')).toMatchObject({ unverified: 1 }))
  await h.service.shutdown()
})

it('says that nobody knows whether a chat still works, also when a peer of it is known to rest', async () => {
  const { h, lead } = await loopWithChat()
  const peer = await peerAtWork(lead)
  await turn(peer, 'peer-1', { outcome: 'success', ...costs(0.25) })
  const summary = rig.host.readStatusSummary.bind(rig.host)
  vi.spyOn(rig.host, 'readStatusSummary').mockImplementation((sessionId) =>
    sessionId === lead ? undefined : summary(sessionId)
  )
  await readAll(h)
  expect(h.work.report('loop-1')).toMatchObject({ working: 0, unverified: 1 })
  await h.service.shutdown()
})

it('stops who works for a chat with its loop, and counts what they had used', async () => {
  const { h, lead } = await loopWithChat()
  const peer = await peerAtWork(lead)
  await turn(peer, 'peer-0', { outcome: 'success', ...costs(0.25) })
  await h.service.stop('loop-1', 'now')
  await vi.waitFor(() =>
    expect(h.nested.sessionsOf('loop-1')).toMatchObject([{ stop: 'proven', lastSeen: 'exited' }])
  )
  expect(observeStructuredSession(peer)).toMatchObject({ status: 'exited' })
  expect(h.work.report('loop-1')).toMatchObject({ working: 0, unverified: 0 })
  await readAll(h)
  expect(h.spentUsd()).toBeCloseTo(0.65)
  expect(await ask(lead, true)).toMatchObject({ ok: false })
  saveConversation()
  await untilSent(() => write(lead, 'Go on.'))
  await openTurn(lead, 'lead-2')
  await untilSent(() => ask(lead, true))
  await h.service.shutdown()
})

/** The person of this chat asks for something that its agent doesn't finish. */
async function stall(chat: string, cost: number): Promise<void> {
  await untilSent(() => write(chat, 'Fix the timeout.'))
  await answer(chat, 'lead-2', 'I can’t', { outcome: 'failure', ...costs(cost) })
}

it('keeps paying for a chat that a person starts fresh, even with nothing left', async () => {
  const { h, lead } = await loopWithChat()
  await stall(lead, 10)
  await readAll(h)
  const next = await goOnFresh(lead)
  await vi.waitFor(() =>
    expect(h.nested.sessionsOf('loop-1').map(({ address }) => address?.sessionId)).toEqual([
      lead,
      next
    ])
  )
  await vi.waitFor(async () =>
    expect((await submissionsOf(next)).at(-1)?.handedOverAt).toBeDefined()
  )
  await answer(next, 'next-1', 'Fixed', { outcome: 'success', ...costs(1.5) })
  await readAll(h)
  await readAll(h)
  expect(h.spentUsd()).toBeCloseTo(11.5)
  expect(await ask(next)).toMatchObject({
    ok: false,
    detail: expect.stringContaining('used up its cost limit')
  })

  await h.service.stop('loop-1', 'now')
  await vi.waitFor(() => expect(observeStructuredSession(next).status).toBe('exited'))
  await h.service.shutdown()
})

it('charges nothing for a fresh start whose chat could not be made, and once when it is made after all', async () => {
  const { h, lead } = await loopWithChat()
  await stall(lead, 1)
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockRejectedValueOnce(
    new Error('no workspace')
  )
  await expect(goOnFresh(lead)).rejects.toThrow('create-failed')
  expect(h.nested.sessionsOf('loop-1')).toHaveLength(1)
  await goOnFresh(lead)
  expect(h.nested.sessionsOf('loop-1')).toHaveLength(2)
  await h.service.shutdown()
})

it('doesn’t pay for a chat started fresh after the loop ended', async () => {
  const { h, lead } = await loopWithChat()
  await stall(lead, 1)
  await h.service.stop('loop-1', 'now')
  await goOnFresh(lead)
  expect(h.nested.sessionsOf('loop-1')).toHaveLength(1)
  await h.service.shutdown()
})

it('finds a chat again whose fresh start Quirky didn’t live to record, or proves it was never made', async () => {
  const { h, lead } = await loopWithChat()
  const payer = loopChatPayer(runtime)
  const made = await running(undefined, { operationId: 'trial-2' })
  const record = rig.store.getRecord(lead)
  if (!record) {
    throw new Error('the chat has no record')
  }
  for (const sessionId of [made, 'never-made']) {
    await payer.replacedBy(record, sessionId)
  }
  expect(h.nested.sessionsOf('loop-1')).toHaveLength(3)
  await h.workOver(h.database).refresh('loop-1', { readsAll: true })
  expect(h.nested.sessionsOf('loop-1').map(({ address }) => address?.sessionId)).toEqual([
    lead,
    made
  ])
  await h.service.shutdown()
})

it('finds a fresh-start launch saved under its old name before the upgrade, and asks for it only once', async () => {
  const { h, lead } = await loopWithChat()
  const successor = await running(undefined, { operationId: 'trial-upgrade' })
  const record = rig.store.getRecord(lead)
  const [leadSession] = h.nested.sessionsOf('loop-1')
  if (!record || !leadSession) {
    throw new Error('the chat and its paid session have records')
  }
  // Saved before the upgrade bound it: the origin the old host wrote, no address yet.
  const saved: NestedOrigin = { kind: 'direct', launchId: `replacing-chat:${successor}` }
  h.nested.addSession({
    loopId: leadSession.loopId,
    n: leadSession.n,
    attempt: leadSession.attempt,
    raceId: leadSession.raceId,
    opId: 'op-saved-before-upgrade',
    origin: saved,
    address: null,
    agent: leadSession.agent,
    model: leadSession.model,
    lastSeen: 'starting',
    finalMicros: null,
    finalSeenAt: null,
    stop: null,
    closedAt: null,
    createdAt: leadSession.createdAt
  })
  expect(replacingChatOrigin(successor)).toEqual(saved)
  expect(h.nested.sessionAskedBy('loop-1', replacingChatOrigin(successor))?.opId).toBe(
    'op-saved-before-upgrade'
  )
  const agents = createNestedAgents({
    runtime,
    tools: {},
    paneSession: () => null,
    findLaunch: () => undefined
  })
  expect(await agents.find(saved)).toMatchObject({ address: { sessionId: successor } })

  // Asked again after the upgrade, the saved launch is the one that is followed and charged.
  await loopChatPayer(runtime).replacedBy(record, successor)
  expect(h.nested.sessionsOf('loop-1')).toHaveLength(2)
  await h.workOver(h.database).refresh('loop-1', { readsAll: true })
  expect(h.nested.sessionsOf('loop-1').map(({ address }) => address?.sessionId)).toEqual([
    lead,
    successor
  ])
  await h.service.shutdown()
})

/** `quirky chat create`, called by the agent of the chat `from` or by a person. */
function createChat(from: string | null) {
  const sessionId = createStructuredAgentSessionId('claude', randomUUID)
  const params = structuredAgentSessionCreateParams({
    sessionId,
    worktree: `id:${WORKTREE}`,
    agent: 'claude',
    randomUuid: randomUUID,
    now: Date.now()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create reads only the chat's claim from the evidence.
  const context = {
    runtime,
    caller: { kind: from === null ? 'desktop' : 'local-cli' },
    ...(from === null ? {} : { orchestrationCompatibilityEvidence: { agentSessionId: from } })
  } as RpcContext
  return { sessionId, create: () => handleStructuredAgentSessionCreate(params, context) }
}

it('pays for a chat that an agent makes with a command, once, until nothing is left', async () => {
  const { h, lead } = await loopWithChat()
  const made = createChat(lead)
  await expect(made.create()).resolves.toMatchObject({ ok: true })
  await expect(made.create()).resolves.toMatchObject({ ok: true, replayed: true })
  const paidFor = () => h.nested.sessionsOf('loop-1').map(({ address }) => address?.sessionId)
  expect(paidFor()).toEqual([lead, made.sessionId])

  await untilSent(() => write(made.sessionId, 'Fix the timeout.'))
  await answer(made.sessionId, 'made-turn', 'Fixed', { outcome: 'success', ...costs(9.6) })
  await readAll(h)
  expect(h.spentUsd()).toBeCloseTo(10)
  const refused = createChat(lead)
  await expect(refused.create()).rejects.toMatchObject({
    code: 'loop_start_refused',
    message: expect.stringContaining('used up its cost limit')
  })
  expect(rig.store.getRecord(refused.sessionId)).toBeNull()
  await expect(createChat(null).create()).resolves.toMatchObject({ ok: true })
  expect(paidFor()).toEqual([lead, made.sessionId])
  await h.service.shutdown()
})

it('charges nothing for a chat that could not be made with a command', async () => {
  const { h, lead } = await loopWithChat()
  vi.spyOn(rig.host, 'create').mockRejectedValueOnce(new Error('disk full'))
  vi.spyOn(rig.host, 'attach').mockRejectedValueOnce(new Error('disk full'))
  await expect(createChat(lead).create()).rejects.toThrow('disk full')
  await readAll(h)
  expect(h.nested.sessionsOf('loop-1')).toHaveLength(1)
  await h.service.shutdown()
})
