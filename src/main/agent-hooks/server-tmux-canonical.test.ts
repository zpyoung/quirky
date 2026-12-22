import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer, _internals } from './server'
import { postHookEvent, PANE } from './server.test-fixtures'
import {
  TMUX_TEST_PANE,
  TMUX_TEST_ROOT,
  TMUX_TEST_ROWS,
  tmuxTestBody
} from '../../shared/tmux-status.test-fixture'

const probe = vi.hoisted(() => vi.fn())
vi.mock('../../shared/tmux-host-attachment-probe', () => ({ probeTmuxHostAttachments: probe }))
class CanonicalTestServer extends AgentHookServer {
  hasLegacyRow(): boolean {
    return this.state.lastStatusByPaneKey.has(TMUX_TEST_PANE)
  }
}
const time = 1_800_000_000_000
const envelope = {
  source: 'opencode',
  paneKey: PANE,
  worktreeId: 'workspace',
  connectionId: null,
  launchToken: 'generation',
  payload: { agentType: 'opencode', state: 'waiting', prompt: 'approval' }
} as const
const unavailable = { ...envelope, statusUnavailable: true, payload: null } as const

describe('main canonical tmux projection', () => {
  let server: CanonicalTestServer
  beforeEach(async () => {
    _internals.resetCachesForTests()
    probe.mockResolvedValue({ clients: [{ pid: 101, pane: '%0' }], rows: TMUX_TEST_ROWS })
    server = new CanonicalTestServer()
    server.setTmuxManagedPtyResolver(async () => TMUX_TEST_ROOT)
    await server.start({ env: 'production' })
  })
  afterEach(() => server.stop())

  it('publishes one canonical outer row, blocks legacy overwrites, and cleans the exact outer and inner subjects', async () => {
    expect((await postHookEvent(server, tmuxTestBody(), '/hook/opencode')).status).toBe(204)
    expect(server.hasLegacyRow()).toBe(false)
    expect(
      server.attestCompatibilityAuthority({
        paneKey: TMUX_TEST_PANE,
        launchTokenHash: createHash('sha256').update('generation').digest('hex'),
        connectionId: null,
        terminalProvenance: 'current_runtime'
      })
    ).toEqual({ paneKey: TMUX_TEST_PANE, source: 'current_hook' })
    expect(server.getCanonicalStatusSnapshot().parents).toHaveLength(2)
    expect(server.getStatusSnapshot()).toMatchObject([{ paneKey: TMUX_TEST_PANE, state: 'done' }])
    server.ingestTerminalStatus({
      paneKey: TMUX_TEST_PANE,
      worktreeId: 'workspace',
      payload: { state: 'working', prompt: 'untrusted repaint', agentType: 'opencode' }
    })
    expect(server.hasLegacyRow()).toBe(false)
    expect(server.getStatusSnapshot()[0]?.state).toBe('done')
    server.clearPaneState(TMUX_TEST_PANE)
    expect(server.getCanonicalStatusSnapshot().parents).toHaveLength(0)
    expect(server.getStatusSnapshot()).toHaveLength(0)
  })
  it('removes canonical tmux status on certified retirement', async () => {
    await postHookEvent(server, tmuxTestBody(), '/hook/opencode')
    server.retirePaneAuthority(TMUX_TEST_PANE)
    expect(server.getStatusSnapshot()).toHaveLength(0)
    expect(server.getCanonicalStatusSnapshot().parents).toHaveLength(0)
  })
  it('dismisses a canonical projection without creating a legacy status copy', async () => {
    await postHookEvent(server, tmuxTestBody(), '/hook/opencode')
    server.dropStatusEntry(TMUX_TEST_PANE, { preserveResumeIdentity: false })
    expect(server.hasLegacyRow()).toBe(false)
    expect(server.getStatusSnapshot()).toHaveLength(0)
    expect(server.getCanonicalStatusSnapshot().parents).toHaveLength(2)
    server.dropStatusEntriesByTabPrefix('tab-tmux')
    expect(server.getCanonicalStatusSnapshot().parents).toHaveLength(0)
  })
})

describe('optional tmux projection wire metadata', () => {
  let server: AgentHookServer
  beforeEach(() => {
    _internals.resetCachesForTests()
    vi.useFakeTimers()
    vi.setSystemTime(time)
    server = new AgentHookServer()
  })
  afterEach(() => {
    server.stop()
    vi.useRealTimers()
  })
  it('preserves host evidence age while keeping local delivery order current', () => {
    server.ingestRemote({ ...envelope, evidenceAgeMs: 60_000 }, 'connection')
    const row = server.getStatusSnapshot().find((entry) => entry.paneKey === PANE)
    expect(row?.evidenceObservedAt).toBe(time - 60_000)
    expect(row?.receivedAt).toBe(time)
    vi.setSystemTime(time + 10_000)
    server.ingestRemote({ ...envelope, evidenceAgeMs: 70_000, isReplay: true }, 'connection')
    expect(
      server.getStatusSnapshot().find((entry) => entry.paneKey === PANE)?.evidenceObservedAt
    ).toBe(time - 60_000)
  })
  it('clears a selected projection only for the matching host, workspace and generation', () => {
    server.ingestRemote(envelope, 'connection')
    server.ingestRemote(unavailable, 'old-connection')
    server.ingestRemote({ ...unavailable, launchToken: 'old-generation' }, 'connection')
    server.ingestRemote({ ...unavailable, worktreeId: 'foreign' }, 'connection')
    expect(server.getStatusSnapshot()).toHaveLength(1)
    server.ingestRemote(unavailable, 'connection')
    expect(server.getStatusSnapshot()).toHaveLength(0)
  })
  it('accepts old relay envelopes and ignores unknown null payloads without fabricating Done', () => {
    server.ingestRemote(envelope, 'connection')
    expect(server.getStatusSnapshot()[0]?.evidenceObservedAt).toBe(time)
    server.ingestRemote({ ...unavailable, statusUnavailable: undefined }, 'connection')
    expect(server.getStatusSnapshot()[0]?.state).toBe('waiting')
  })
  it('rejects invalid ages and never forwards absolute host clocks', () => {
    for (const age of [-1, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 1.5]) {
      server.ingestRemote({ ...envelope, evidenceAgeMs: age }, 'connection')
    }
    expect(server.getStatusSnapshot()).toHaveLength(0)
  })
})
