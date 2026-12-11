import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeHookPayload } from '../../../shared/agent-hook-listener'
import { createHookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import {
  AgentTransitionDetector,
  agentPaneWorkspace
} from '../../agent-hooks/agent-transition-detector'
import { AgentHookServer } from '../../agent-hooks/server'
import { buildBody, PANE, postHookEvent } from '../../agent-hooks/server.test-fixtures'
import { PermissionSource } from './permission'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => null }))

const WORKSPACE = 'folder:11111111-1111-4111-8111-111111111111'
const SESSION = '22222222-2222-4222-8222-222222222222'
const PROMPT = { hook_event_name: 'UserPromptSubmit', prompt: 'Fixture turn' }
const INPUT = { mcp_server_name: 'fixture', elicitation_id: 'fixture-input' }
const OPEN = { hook_event_name: 'Elicitation', mode: 'form', ...INPUT }
const END = { hook_event_name: 'ElicitationResult', ...INPUT }
const IDLE = { hook_event_name: 'Stop' }

function body(event: Record<string, unknown>, launchToken = 'current-launch') {
  return buildBody({ session_id: SESSION, ...event }, { launchToken, worktreeId: WORKSPACE })
}

const dispose: (() => void)[] = []
afterEach(() => {
  for (let release = dispose.pop(); release; release = dispose.pop()) {
    release()
  }
})

async function host() {
  const server = new AgentHookServer()
  dispose.push(() => server.stop())
  const { ledger, dispose: stopLedger } = sourceTestLedger()
  dispose.push(stopLedger)
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => undefined,
    subscribeToPtyExit: () => () => {},
    now: Date.now
  })
  const source = new PermissionSource({
    ledger: () => ledger,
    readHookRow: (pane) => detector.latestRow(pane),
    workspaceOfRow: (row) =>
      row.worktreeId ? agentPaneWorkspace(row.worktreeId, row.connectionId) : null,
    now: Date.now
  })
  dispose.push(
    detector.subscribe((change) => source.observe(change)),
    detector.attach(server)
  )
  await server.start({ env: 'production' })
  return {
    server,
    snapshot: () => ledger.snapshot(),
    recent: () => ledger.recent(Date.now()),
    row: () => detector.latestRow(PANE),
    currentItem: () => source.itemFor(PANE),
    post: async (event: Record<string, unknown>, launchToken?: string) => {
      expect((await postHookEvent(server, body(event, launchToken))).status).toBe(204)
    }
  }
}

const DIALOGUE = {
  kind: 'permission',
  title: 'Claude needs your input',
  source: { kind: 'terminal-agent', id: PANE, worktreeId: WORKSPACE },
  counted: true,
  answerShape: 'none'
}

function relayElicitation() {
  const listener = createHookListenerState()
  normalizeHookPayload(listener, 'claude', body(PROMPT), 'production')
  const event = normalizeHookPayload(listener, 'claude', body(OPEN), 'production')
  if (!event) {
    throw new Error('The Claude receiver rejected the elicitation fixture')
  }
  return event
}

describe('Claude MCP elicitation in Needs You', () => {
  it('does not make a dialogue from a toolless waiting row without the input marker', async () => {
    const h = await host()
    h.server.ingestRemote(
      {
        paneKey: PANE,
        worktreeId: WORKSPACE,
        source: 'claude',
        payload: { agentType: 'claude', state: 'waiting', prompt: 'Fixture turn' }
      },
      'fixture-ssh'
    )
    expect(h.row()).toMatchObject({ state: 'waiting', connectionId: 'fixture-ssh' })
    expect(h.snapshot()).toEqual([])
    expect(h.currentItem()).toBeNull()
  })

  it('does not make a dialogue from an ordinary idle Claude turn', async () => {
    const h = await host()
    await h.post(PROMPT)
    await h.post(IDLE)
    expect(h.row()?.state).toBe('done')
    expect(h.snapshot()).toEqual([])
  })

  it('shows a verified input marker and removes the dialogue when that input settles', async () => {
    const h = await host()
    await h.post(PROMPT)
    await h.post(OPEN)
    expect(h.row()).toMatchObject({
      connectionId: null,
      launchToken: 'current-launch',
      state: 'waiting'
    })
    expect(h.snapshot()).toMatchObject([DIALOGUE])
    const item = h.currentItem()
    expect(item?.command).toBeUndefined()
    expect(item?.answerOptions ?? []).toEqual([])
    expect(h.row()).toHaveProperty('claudeElicitationPending', true)

    await h.post(END)
    expect(h.row()?.state).toBe('working')
    expect(h.row()).not.toHaveProperty('claudeElicitationPending')
    expect(h.snapshot()).toEqual([])
    expect(h.currentItem()).toBeNull()
    expect(h.recent()).toMatchObject([{ id: item?.id, state: 'resolved' }])
  })

  it('does not reopen a dialogue from a cached relay replay', async () => {
    const h = await host()
    const event = relayElicitation()
    h.server.ingestRemote({ ...event, isReplay: true }, 'fixture-ssh')
    expect(h.row()).toMatchObject({
      connectionId: 'fixture-ssh',
      state: 'waiting',
      observation: { origin: 'hook', kind: 'snapshot' }
    })
    expect(h.snapshot()).toEqual([])
    expect(h.currentItem()).toBeNull()
    expect(h.row()).toHaveProperty('claudeElicitationPending', true)

    h.server.ingestRemote(event, 'fixture-ssh')
    expect(h.row()?.observation).toMatchObject({ origin: 'hook', kind: 'transition' })
    expect(h.snapshot()).toMatchObject([DIALOGUE])

    h.server.clearStatusEntriesForConnection('fixture-ssh')
    expect(h.snapshot()).toEqual([])
    h.server.ingestRemote({ ...event, isReplay: true }, 'fixture-ssh')
    expect(h.snapshot()).toEqual([])
    expect(h.currentItem()).toBeNull()
  })

  it('does not open a dialogue from a retired launch in a reused pane', async () => {
    const h = await host()
    await h.post(PROMPT, 'retired-launch')
    h.server.retirePaneAuthority(PANE)
    await h.post({ hook_event_name: 'SessionStart', source: 'startup' })
    await h.post(PROMPT)
    expect(h.row()).toMatchObject({ launchToken: 'current-launch', state: 'working' })

    await h.post(OPEN, 'retired-launch')
    expect(h.snapshot()).toEqual([])
    expect(h.row()).toMatchObject({ launchToken: 'current-launch', state: 'working' })

    await h.post(OPEN)
    expect(h.snapshot()).toMatchObject([DIALOGUE])
  })

  it('keeps the dialogue on its exact owner even when another host has the same IDs', async () => {
    const a = await host()
    const b = await host()
    await a.post(PROMPT)
    await b.post(PROMPT)
    await a.post(OPEN)
    expect(a.snapshot()).toMatchObject([DIALOGUE])
    expect(b.snapshot()).toEqual([])

    await b.post(OPEN)
    const bItem = b.currentItem()
    expect(bItem).toMatchObject(DIALOGUE)
    await a.post(END)
    expect(a.snapshot()).toEqual([])
    expect(b.snapshot()).toMatchObject([{ ...DIALOGUE, id: bItem?.id }])
    await b.post(END)
    expect(b.snapshot()).toEqual([])
  })
})
