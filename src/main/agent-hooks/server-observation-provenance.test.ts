import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentHookServer, _internals } from './server'
import { makePaneKey } from '../../shared/stable-pane-id'
import type { AgentStatusObservation } from '../../shared/agent-status-observation'

const LEAF = '11111111-1111-4111-8111-111111111111'
const PANE = makePaneKey('tab-1', LEAF)
const CONNECTION = 'ssh-provenance'

type Observed = { paneKey: string; observation?: AgentStatusObservation }

function collectObservations(server: AgentHookServer): Observed[] {
  const seen: Observed[] = []
  server.setListener((payload) => {
    seen.push({ paneKey: payload.paneKey, observation: payload.observation })
  })
  return seen
}

function lastObservation(seen: Observed[]): AgentStatusObservation {
  const observation = seen.at(-1)?.observation
  if (!observation) {
    throw new Error('expected the last emitted status to carry an observation')
  }
  return observation
}

describe('agent status observation provenance', () => {
  const servers: AgentHookServer[] = []

  beforeEach(() => {
    _internals.resetCachesForTests()
  })

  afterEach(() => {
    for (const server of servers) {
      server.stop()
    }
    servers.length = 0
    vi.restoreAllMocks()
  })

  /** Relays one event; every envelope field beyond the defaults is passed through verbatim. */
  function relayed(
    server: AgentHookServer,
    event: Record<string, unknown>,
    payload: { state?: 'working' | 'done'; prompt: string; agentType?: string }
  ): void {
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        source: 'claude',
        hookEventName: 'UserPromptSubmit',
        ...event,
        payload: { state: 'working', agentType: 'claude', ...payload }
      },
      CONNECTION
    )
  }

  function newServer(): AgentHookServer {
    const server = new AgentHookServer()
    servers.push(server)
    return server
  }

  it('stamps relayed hook events as hook-origin transitions', () => {
    const server = newServer()
    const seen = collectObservations(server)

    relayed(server, { hookEventName: 'PostToolUse' }, { prompt: 'relayed' })

    expect(lastObservation(seen)).toMatchObject({
      origin: 'hook',
      kind: 'transition',
      authorityId: expect.stringMatching(/^main-agent-hooks:/),
      observedAt: expect.any(Number)
    })
    expect(lastObservation(seen).boundary).toBeUndefined()
  })

  it('stamps main-parsed OSC 9999 rows as osc-origin snapshots', () => {
    const server = newServer()
    const seen = collectObservations(server)

    server.ingestTerminalStatus({
      paneKey: PANE,
      tabId: 'tab-1',
      payload: { state: 'working', prompt: 'from bytes', agentType: 'codex' }
    })

    expect(lastObservation(seen)).toMatchObject({ origin: 'osc', kind: 'snapshot' })
  })

  it('stamps a relay replay as a snapshot, not a fresh transition', () => {
    const server = newServer()
    const seen = collectObservations(server)

    relayed(server, { isReplay: true }, { prompt: 'replayed' })

    expect(lastObservation(seen).kind).toBe('snapshot')
  })

  it('marks a resume-identity refresh as identity-only rather than a turn transition', () => {
    const server = newServer()
    const seen = collectObservations(server)

    relayed(
      server,
      {
        source: 'pi',
        hookEventName: 'before_agent_start',
        providerSessionOnly: true,
        providerSession: {
          key: 'session_id',
          id: 'pi-session-1',
          transcriptPath: '/tmp/pi-session-1.json'
        }
      },
      { state: 'done', prompt: '', agentType: 'pi' }
    )

    expect(lastObservation(seen).kind).toBe('identity-only')
  })

  // Why: this is the whole point of stamping boundary from the listener's own classifier.
  // `before_agent_start`, `BeforeAgent` and `agent.start` are NOT the two raw literals the
  // retired-pane gate matches, so a second hand-written list here would report them as
  // non-boundaries — exactly the defect PR #14626 fixed one instance of.
  it.each([
    { source: 'claude', hookEventName: 'UserPromptSubmit', agentType: 'claude' },
    { source: 'pi', hookEventName: 'before_agent_start', agentType: 'pi' },
    { source: 'gemini', hookEventName: 'BeforeAgent', agentType: 'gemini' },
    { source: 'amp', hookEventName: 'agent.start', agentType: 'amp' },
    { source: 'cursor', hookEventName: 'beforeSubmitPrompt', agentType: 'cursor' }
  ])(
    'stamps boundary for $source $hookEventName even though it is not a gate literal',
    ({ source, hookEventName, agentType }) => {
      const server = newServer()
      const seen = collectObservations(server)

      relayed(server, { source, hookEventName }, { prompt: 'a new turn', agentType })

      expect(lastObservation(seen).boundary).toBe(true)
    }
  )

  it('does not stamp boundary for a mid-turn event of a boundary-capable provider', () => {
    const server = newServer()
    const seen = collectObservations(server)

    relayed(
      server,
      { source: 'gemini', hookEventName: 'PostToolUse' },
      { prompt: 'mid turn', agentType: 'gemini' }
    )

    expect(lastObservation(seen).boundary).toBeUndefined()
  })

  it('advances revision per accepted observation and bumps incarnation when a retired pane restarts', () => {
    const server = newServer()
    const seen = collectObservations(server)

    relayed(server, {}, { prompt: 'first turn' })
    const first = lastObservation(seen)

    relayed(server, { hookEventName: 'Stop' }, { state: 'done', prompt: 'first turn' })
    const second = lastObservation(seen)

    expect(second.revision).toBeGreaterThan(first.revision)
    expect(second.incarnation).toBe(first.incarnation)

    server.retirePaneAuthority(PANE)
    relayed(server, {}, { prompt: 'reused pane' })
    const restarted = lastObservation(seen)

    expect(restarted.incarnation).toBeGreaterThan(second.incarnation)
    expect(restarted.revision).toBeGreaterThan(second.revision)
  })

  it('never persists the observation to last-status.json', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'quirky-observation-'))
    try {
      const server = newServer()
      await server.start({ env: 'production', userDataPath })
      relayed(server, { worktreeId: 'wt-1' }, { prompt: 'persist me' })
      server.flushStatusPersistSync()

      const path = join(userDataPath, 'agent-hooks', 'last-status.json')
      expect(existsSync(path)).toBe(true)
      const file = readFileSync(path, 'utf8')
      // Why: the sequencer that issued it dies with the process, so a stored copy could only
      // rehydrate as an ordering claim from a dead authority.
      expect(file).not.toContain('observation')
      expect(JSON.parse(file).entries[PANE].observation).toBeUndefined()
    } finally {
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })
})
