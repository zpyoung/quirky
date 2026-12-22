import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from './server'
import {
  AGENT_STATUS_STALE_AFTER_MS,
  parseAgentStatusPayload
} from '../../shared/agent-status-types'
import { AGENT_STATUS_RUNS_RUNTIME_CAPABILITY } from '../../shared/agent-status-run-capability'
import { makePaneKey } from '../../shared/stable-pane-id'
import { PANE } from './server.test-fixtures'
import { disposeHookRig, startHookServer, tempDir } from './server-hook-rig.test-fixture'

beforeEach(() => _internals.resetCachesForTests())

afterEach(() => {
  disposeHookRig()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

type Envelope = Parameters<AgentHookServer['ingestRemote']>[0]

function relay(
  server: AgentHookServer,
  envelope: Partial<Envelope>,
  connectionId = 'conn-1'
): void {
  server.ingestRemote(
    { paneKey: PANE, tabId: 'tab-1', worktreeId: 'wt-1', payload: {}, ...envelope },
    connectionId
  )
}

function parsed(fields: Record<string, unknown>) {
  const payload = parseAgentStatusPayload(JSON.stringify(fields))
  if (!payload) {
    throw new Error('parseAgentStatusPayload returned null for a known-good fixture')
  }
  return payload
}

const workingClaude = () => parsed({ state: 'working', prompt: 'p', agentType: 'claude' })

function listening() {
  const server = new AgentHookServer()
  const listener = vi.fn()
  server.setListener(listener)
  return { server, listener }
}

function fakeNow(at = 1_000): void {
  vi.useFakeTimers()
  vi.setSystemTime(at)
}

const PI_SESSION = {
  key: 'session_id' as const,
  id: 'pi-session-1',
  transcriptPath: '/tmp/pi-session-1.jsonl'
}
const PI_SESSION_ONLY = {
  providerSession: { ...PI_SESSION },
  providerSessionOnly: true,
  payload: { state: 'done', prompt: '', agentType: 'pi' }
}

describe('AgentHookServer ingestRemote', () => {
  it('caches and replays Pi session identity without exposing a turn-status change', () => {
    fakeNow()
    const { server, listener } = listening()
    const statusChangeListener = vi.fn()
    server.subscribeStatusChanges(statusChangeListener)

    relay(server, PI_SESSION_ONLY)

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: PANE,
        connectionId: 'conn-1',
        providerSessionOnly: true,
        providerSession: PI_SESSION
      })
    )
    expect(statusChangeListener).toHaveBeenCalledWith([])
    expect(server.getStatusChangeSnapshot()).toEqual([])
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        providerSessionOnly: true,
        providerSession: expect.objectContaining({ transcriptPath: '/tmp/pi-session-1.jsonl' })
      })
    ])

    const replayListener = vi.fn()
    server.setListener(replayListener)
    expect(replayListener).toHaveBeenCalledWith(
      expect.objectContaining({ paneKey: PANE, providerSessionOnly: true, isReplay: true })
    )
  })

  it('fans a Pi session-only status out to plugins, not just the renderer', () => {
    const { server, listener } = listening()
    const pluginListener = vi.fn()
    server.subscribeEnrichedStatus(pluginListener)

    relay(server, PI_SESSION_ONLY)

    // The session-only path returns early, so it must not skip the plugin tap.
    const sessionOnly = expect.objectContaining({ paneKey: PANE, providerSessionOnly: true })
    expect(listener).toHaveBeenCalledWith(sessionOnly)
    expect(pluginListener).toHaveBeenCalledWith(sessionOnly)
  })

  it('rejects invalid remote metadata-only session envelopes', () => {
    const { server, listener } = listening()

    relay(server, { ...PI_SESSION_ONLY, providerSession: undefined })
    relay(server, {
      ...PI_SESSION_ONLY,
      providerSession: { key: 'session_id', id: 'pi-session-1' }
    })
    relay(server, {
      ...PI_SESSION_ONLY,
      payload: { state: 'done', prompt: '', agentType: 'claude' }
    })

    expect(listener).not.toHaveBeenCalled()
    expect(server.getStatusSnapshot()).toEqual([])
  })

  it('stamps connectionId and forwards a valid relay envelope to the listener', () => {
    const { server, listener } = listening()
    const payload = workingClaude()
    relay(server, { payload })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        connectionId: 'conn-1',
        receivedAt: expect.any(Number),
        stateStartedAt: expect.any(Number),
        payload
      })
    )
  })

  const parentCodex = {
    hasExplicitPrompt: true,
    payload: { state: 'working', prompt: 'parent codex', agentType: 'codex' }
  }
  const nestedClaude = {
    prompt: 'nested claude',
    agentType: 'claude',
    toolName: 'Read',
    toolInput: '00-review-context.md'
  }
  const parentStill = expect.objectContaining({
    payload: expect.objectContaining({
      state: 'working',
      prompt: 'parent codex',
      agentType: 'codex'
    })
  })

  function nestedInsideCodex(payload: Record<string, unknown>) {
    fakeNow()
    const pane = listening()
    relay(pane.server, parentCodex)
    vi.setSystemTime(1_100)
    relay(pane.server, { hasExplicitPrompt: true, payload })
    return pane
  }

  it('preserves active pane status when a nested remote hook reports another agent', () => {
    const { server, listener } = nestedInsideCodex({ state: 'working', ...nestedClaude })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        state: 'working',
        prompt: 'parent codex',
        agentType: 'codex',
        receivedAt: 1_000
      })
    ])
    expect(listener).toHaveBeenLastCalledWith(parentStill)
  })

  it('ignores nested remote done while the parent pane agent is still active', () => {
    const { server, listener } = nestedInsideCodex({
      state: 'done',
      ...nestedClaude,
      lastAssistantMessage: 'child finished'
    })

    const snapshot = server.getStatusSnapshot()
    expect(snapshot).toHaveLength(1)
    expect(snapshot[0]).toMatchObject({
      paneKey: PANE,
      state: 'working',
      prompt: 'parent codex',
      agentType: 'codex',
      receivedAt: 1_000,
      stateStartedAt: 1_000
    })
    expect(snapshot[0].toolName).toBeUndefined()
    expect(snapshot[0].toolInput).toBeUndefined()
    expect(snapshot[0].lastAssistantMessage).toBeUndefined()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenLastCalledWith(parentStill)
  })

  it.each([
    {
      name: 'allows remote pane identity to change after the prior turn is done',
      prior: { state: 'done', prompt: 'parent codex' },
      at: 1_100,
      prompt: 'real claude turn'
    },
    {
      name: 'allows stale active remote pane identity to change',
      prior: { state: 'working', prompt: 'old codex turn' },
      at: 1_000 + AGENT_STATUS_STALE_AFTER_MS + 1,
      prompt: 'new claude turn'
    }
  ])('$name', ({ prior, at, prompt }) => {
    fakeNow()
    const server = new AgentHookServer()
    relay(server, { payload: { ...prior, agentType: 'codex' } })

    vi.setSystemTime(at)
    relay(server, { payload: { state: 'working', prompt, agentType: 'claude' } })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ state: 'working', prompt, agentType: 'claude', receivedAt: at })
    ])
  })

  it('lets remote Claude permission clear when matching approved tool execution starts', () => {
    const server = new AgentHookServer()
    const bash = { agentType: 'claude', toolName: 'Bash', toolInput: 'pnpm test' }
    const owner = { toolAgentId: 'agent-subagent-a', toolAgentType: 'Review' }
    relay(server, {
      ...owner,
      hookEventName: 'PermissionRequest',
      payload: parsed({ state: 'waiting', ...bash })
    })
    relay(server, {
      ...owner,
      hookEventName: 'PreToolUse',
      toolUseId: 'toolu-approved-remote',
      payload: parsed({ state: 'working', ...bash })
    })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        connectionId: 'conn-1',
        state: 'working',
        ...bash
      })
    ])
  })

  // Why: these bypass parseAgentStatusPayload where needed — ingestRemote is the trust boundary under test, not the parser.
  it.each<{ name: string; envelope: () => Partial<Envelope>; connectionId?: string }>([
    {
      name: 'drops envelopes whose payload state is not in AGENT_STATUS_STATES',
      envelope: () => ({ payload: { state: 'nonsense', prompt: '', agentType: 'claude' } })
    },
    {
      // 201 chars — one past the listener's 200-char cap.
      name: 'drops envelopes whose paneKey exceeds MAX_PANE_KEY_LEN',
      envelope: () => ({ paneKey: 'a'.repeat(201), payload: workingClaude() })
    },
    {
      name: 'drops remote relay envelopes with legacy numeric paneKeys before cache mutation',
      envelope: () => ({ paneKey: 'tab-1:0', payload: workingClaude() })
    },
    {
      name: 'drops remote relay envelopes whose tabId disagrees with the paneKey tab',
      envelope: () => ({ tabId: 'tab-other', payload: workingClaude() })
    },
    {
      name: 'rejects whitespace-only connectionId',
      envelope: () => ({ payload: workingClaude() }),
      connectionId: '   '
    },
    {
      name: 'rejects non-string tabId',
      envelope: () => ({ tabId: 123 as unknown as string, payload: workingClaude() })
    },
    {
      name: 'rejects empty paneKey after trim',
      envelope: () => ({ paneKey: '   ', payload: workingClaude() })
    }
  ])('$name', ({ envelope, connectionId }) => {
    const { server, listener } = listening()
    relay(server, envelope(), connectionId)
    expect(listener).not.toHaveBeenCalled()
    expect(server.getStatusSnapshot()).toEqual([])
  })

  it('maps registered legacy numeric relay pane keys to stable pane keys', () => {
    const server = new AgentHookServer()
    const payload = workingClaude()
    const listener = vi.fn()
    server.registerPaneKeyAlias('tab-1:0', PANE)
    server.setListener(listener)
    relay(server, { paneKey: 'tab-1:0', payload })
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        connectionId: 'conn-1',
        payload
      })
    )
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE, tabId: 'tab-1', state: 'working', prompt: 'p' })
    ])
  })

  it('normalizes inner payload via normalizeAgentStatusPayload — clamps oversized prompt', () => {
    // Why: a buggy/malicious relay could forward an over-cap field, so ingestRemote re-runs the normalizer to enforce the AGENT_STATUS_MAX_FIELD_LENGTH cap at the trust boundary.
    const { server, listener } = listening()
    relay(server, {
      payload: { state: 'working', prompt: 'x'.repeat(500), agentType: 'claude' }
    })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0][0].payload.prompt.length).toBe(200)
  })

  it('never falls back to the legacy writer for a run-capable peer', () => {
    const server = new AgentHookServer()
    relay(server, {
      advertisedAgentStatusCapabilities: [],
      payload: { state: 'working', prompt: 'unsupported peer', agentType: 'claude' }
    })
    const olderPeerRow = server.getStatusSnapshot()[0]

    relay(server, {
      advertisedAgentStatusCapabilities: [AGENT_STATUS_RUNS_RUNTIME_CAPABILITY],
      payload: { state: 'done', prompt: 'capable peer', agentType: 'claude' }
    })

    expect(server.getStatusSnapshot()).toEqual([olderPeerRow])
  })
})

describe('AgentHookServer AI Vault liveness identity', () => {
  const vaultPane = makePaneKey('external-live', '11111111-1111-4111-8111-111111111111')
  const providerSession = { key: 'session_id' as const, id: 'session-live' }

  function seedLocalIdentity(server: AgentHookServer): void {
    const payload = { state: 'working' as const, prompt: 'test', agentType: 'gemini' }
    server.ingestRemote({ paneKey: vaultPane, providerSession, payload }, 'seed-connection')
    server.ingestTerminalStatus({ paneKey: vaultPane, connectionId: null, payload })
  }

  it('retains provider identity after a live row is dismissed', () => {
    const server = new AgentHookServer()
    seedLocalIdentity(server)
    server.dropStatusEntry(vaultPane)

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ connectionId: null, providerSession, providerSessionOnly: true })
    ])
    expect(server.getStatusChangeSnapshot()).toEqual([])
  })

  it('hydrates dismissed provider identity without reviving visible status', async () => {
    const userDataPath = tempDir('quirky-ai-vault-liveness-')
    const first = await startHookServer({ env: 'production', userDataPath })
    seedLocalIdentity(first)
    first.dropStatusEntry(vaultPane)
    first.flushStatusPersistSync()
    first.stop()

    const second = await startHookServer({ env: 'production', userDataPath })
    expect(second.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        providerSession,
        providerSessionOnly: true,
        restoredUnconfirmed: true
      })
    ])
    expect(second.getStatusChangeSnapshot()).toEqual([])
  })
})
