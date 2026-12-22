import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from './server'
import { PANE } from './server.test-fixtures'

beforeEach(() => _internals.resetCachesForTests())

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

type Envelope = Parameters<AgentHookServer['ingestRemote']>[0]
type Osc = Parameters<AgentHookServer['ingestTerminalStatus']>[0]

function hookRow(server: AgentHookServer, envelope: Omit<Envelope, 'paneKey'>): void {
  server.ingestRemote({ paneKey: PANE, ...envelope }, 'conn-1')
}

function repaint(server: AgentHookServer, payload: Osc['payload']): void {
  server.ingestTerminalStatus({ paneKey: PANE, connectionId: 'conn-1', payload })
}

function listening() {
  const server = new AgentHookServer()
  const listener = vi.fn()
  server.setListener(listener)
  return { server, listener }
}

function fakeNow(): void {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
}

const current = (server: AgentHookServer) => server.getStatusSnapshot()[0]
const inPane = { paneKey: PANE, tabId: 'tab-1', worktreeId: 'wt-1' }
const stateIs = (state: string) =>
  expect.objectContaining({ payload: expect.objectContaining({ state }) })

describe('AgentHookServer ingestTerminalStatus', () => {
  it('keeps hook monitoring mode across an equivalent OSC ping until a hook clears it', () => {
    const server = new AgentHookServer()
    const watching = {
      state: 'working' as const,
      prompt: 'watch the build',
      agentType: 'claude' as const
    }

    hookRow(server, {
      source: 'claude',
      hookEventName: 'Stop',
      payload: { ...watching, workingMode: 'monitoring' }
    })
    repaint(server, watching)

    expect(current(server)).toMatchObject({ state: 'working', workingMode: 'monitoring' })

    hookRow(server, {
      source: 'claude',
      hookEventName: 'PreToolUse',
      payload: { ...watching, toolName: 'Read' }
    })

    expect(current(server)?.workingMode).toBeUndefined()
  })

  it('preserves a hook turn stamp when an OSC repaint omits hook-only completion text', () => {
    const { server, listener } = listening()
    const review = {
      state: 'working' as const,
      prompt: 'review the PR',
      agentType: 'claude' as const
    }

    hookRow(server, { payload: review })
    listener.mockClear()
    hookRow(server, {
      payload: {
        ...review,
        lastAssistantMessage: 'Review complete.',
        turnCompletedAt: 1_700_000_005_000
      }
    })
    repaint(server, review)

    expect(listener).toHaveBeenCalledOnce()
    expect(current(server)).toMatchObject({
      state: 'working',
      lastAssistantMessage: 'Review complete.',
      turnCompletedAt: 1_700_000_005_000
    })

    repaint(server, { ...review, state: 'done' })

    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenLastCalledWith(stateIs('done'))
  })

  it('accepts an identical-prompt hook boundary after a stamped turn', () => {
    const { server, listener } = listening()
    const check = { state: 'working', prompt: 'check status', agentType: 'claude' }

    hookRow(server, {
      hookEventName: 'Stop',
      payload: { ...check, turnCompletedAt: 1_700_000_005_000 }
    })
    hookRow(server, { hookEventName: 'UserPromptSubmit', payload: check })

    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          state: 'working',
          prompt: 'check status',
          turnCompletedAt: undefined
        })
      })
    )
    expect(current(server)?.turnCompletedAt).toBeUndefined()
  })

  // Why: the OSC 9999 payload cannot carry a provider session, so letting it overwrite the row
  // erased the session id from persisted rows and from headless `quirky serve` — which serves these
  // rows straight to mobile — leaving Chat UI with no transcript to subscribe to (#10630).
  const providerSession = { key: 'session_id' as const, id: 'claude-session-1' }
  const diff = { prompt: 'summarize the diff', agentType: 'claude' as const }

  it('keeps the cached provider session when an OSC status completes the turn', () => {
    const server = new AgentHookServer()
    hookRow(server, { providerSession, payload: { state: 'working', ...diff } })
    repaint(server, { state: 'done', ...diff })
    expect(current(server)).toMatchObject({ state: 'done', providerSession })
  })

  // Why: an OSC ping that names no agent — or the literal 'unknown', which
  // resolveAgentStatusIdentity treats identically — makes no claim about the pane's identity, so it
  // must not read as a mismatch. Missing this stripped the session from persisted and headless rows
  // while the live renderer kept it, blanking mobile chat only after a restart (#10630).
  it.each([undefined, 'unknown' as const])(
    'keeps the cached provider session when an OSC status claims agentType %s',
    (agentType) => {
      const server = new AgentHookServer()
      hookRow(server, { providerSession, payload: { state: 'working', ...diff } })
      repaint(server, {
        state: 'done',
        prompt: diff.prompt,
        ...(agentType ? { agentType } : {})
      })
      expect(current(server)).toMatchObject({ providerSession })
    }
  )

  it('drops the cached provider session when an OSC status starts a new turn', () => {
    const server = new AgentHookServer()
    hookRow(server, {
      providerSession,
      payload: { state: 'done', prompt: 'first', agentType: 'claude' }
    })
    repaint(server, { state: 'working', prompt: 'second', agentType: 'claude' })
    expect(current(server)?.providerSession).toBeUndefined()
  })

  // built per use: production forwards the payload by reference, so a shared one cannot fail
  const shipIt = () => ({
    state: 'working' as const,
    prompt: 'ship it',
    agentType: 'codex' as const
  })

  it('forwards runtime terminal status through the normal listener and snapshot path', () => {
    fakeNow()
    const { server, listener } = listening()

    server.ingestTerminalStatus({ ...inPane, payload: shipIt() })

    const stamped = {
      ...inPane,
      connectionId: null,
      receivedAt: 1_000,
      evidenceObservedAt: 1_000,
      stateStartedAt: 1_000
    }
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ ...stamped, payload: shipIt() })
    )
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ ...stamped, ...shipIt() })
    ])
  })

  const legacy = {
    paneKey: 'legacy-tab:7',
    tabId: 'legacy-tab',
    ptyId: 'legacy-pty',
    terminalHandle: 'term_legacy',
    payload: { state: 'working' as const, prompt: 'legacy task', agentType: 'codex' as const }
  }

  it('accepts a runtime-owned legacy pane without opening legacy relay ingress', () => {
    const server = new AgentHookServer()

    server.ingestTerminalStatus({ ...legacy, worktreeId: 'wt-1' })

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: 'legacy-tab:7',
        tabId: 'legacy-tab',
        terminalHandle: 'term_legacy',
        prompt: 'legacy task'
      })
    ])
    server.stop()
  })

  it.each([
    ['PTY id', { ptyId: undefined }],
    ['terminal handle', { terminalHandle: undefined }],
    ['matching tab', { tabId: 'other-tab' }]
  ])('rejects a legacy terminal row without its runtime-owned %s', (_label, overrides) => {
    const server = new AgentHookServer()
    server.ingestTerminalStatus({ ...legacy, ...overrides })

    expect(server.getStatusSnapshot()).toEqual([])
    server.stop()
  })

  it('suppresses exact duplicate runtime terminal status observations', () => {
    fakeNow()
    const { server, listener } = listening()
    const event = { ...inPane, payload: { ...shipIt(), prompt: 'same turn' } }

    server.ingestTerminalStatus(event)
    vi.setSystemTime(1_250)
    server.ingestTerminalStatus(event)

    expect(listener).toHaveBeenCalledTimes(1)
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        receivedAt: 1_250,
        evidenceObservedAt: 1_250,
        stateStartedAt: 1_000,
        state: 'working',
        prompt: 'same turn'
      })
    ])
  })

  it('preserves runtime terminal status connection identity', () => {
    fakeNow()
    const { server, listener } = listening()

    server.ingestTerminalStatus({ ...inPane, connectionId: 'ssh-conn-1', payload: shipIt() })

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ ...inPane, connectionId: 'ssh-conn-1', payload: shipIt() })
    )
    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        connectionId: 'ssh-conn-1',
        state: 'working',
        prompt: 'ship it'
      })
    ])
  })

  it('rejects runtime terminal status with mismatched tab identity', () => {
    const { server, listener } = listening()

    server.ingestTerminalStatus({ ...inPane, tabId: 'other-tab', payload: shipIt() })

    expect(listener).not.toHaveBeenCalled()
    expect(server.getStatusSnapshot()).toEqual([])
  })
})

describe('the main agent fact across an OSC repaint', () => {
  it('carries the hook row main agent while OSC repaints the same state, and drops it on a state edge', () => {
    const server = new AgentHookServer()
    const build = { prompt: 'watch the build', agentType: 'claude' as const }
    hookRow(server, {
      source: 'claude',
      hookEventName: 'Stop',
      payload: {
        ...build,
        state: 'working',
        workingMode: 'monitoring',
        mainAgent: { state: 'done', stateStartedAt: 10 }
      }
    })
    repaint(server, { ...build, state: 'working', toolName: 'Bash' })
    expect(current(server)).toMatchObject({
      state: 'working',
      toolName: 'Bash',
      mainAgent: { state: 'done', stateStartedAt: 10 }
    })

    // OSC cannot date a turn edge: a different state is a main agent it has no fact about.
    repaint(server, { ...build, state: 'done' })
    expect(current(server)).toMatchObject({ state: 'done' })
    expect(current(server)).not.toHaveProperty('mainAgent')
  })
})
