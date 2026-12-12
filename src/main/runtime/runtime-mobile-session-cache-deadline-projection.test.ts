import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../shared/agent-status-types'
import type { RuntimeMobileSessionTabsSnapshot } from '../../shared/runtime-types'
import { projectRuntimeMobileSessionTabs } from './runtime-mobile-session-projection'
import type { RuntimeMobileSessionProjectionHost } from './runtime-mobile-session-projection-contract'
import type { RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'

const NOW = 1_800_000_000_000
const TTL_MS = 300_000

function projectTerminal(options: {
  ttlMs?: number
  connected?: boolean
  connectionId?: string | null
  status?: Partial<AgentStatusEntry>
}) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: projection reads only these fields of the PTY record.
  const pty = {
    ptyId: 'live-pty',
    connected: options.connected ?? true,
    connectionId: options.connectionId === undefined ? null : options.connectionId,
    incarnationId: 'incarnation'
  } as RuntimePtyWorktreeRecord
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test row needs only the fields the phone projection reads.
  const agentStatus = {
    state: 'done',
    prompt: '',
    updatedAt: NOW - 60_000,
    stateStartedAt: NOW - 60_000,
    agentType: 'claude',
    paneKey: 'tab:leaf',
    ...options.status
  } as AgentStatusEntry
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub implements every host member this projection path calls.
  const host = {
    ...(options.ttlMs !== undefined ? { getPromptCacheTtlMs: () => options.ttlMs } : {}),
    tabs: new Map(),
    leaves: new Map(),
    ptysById: new Map([[pty.ptyId, pty]]),
    getLiveBrowserTabs: () => new Map(),
    getProviderSessionRows: () => [],
    getProviderSessionSnapshot: () => [],
    getLeafKey: () => 'leaf',
    findPty: () => pty,
    getRetainedStatus: () => null,
    getTrackedTitle: () => null,
    getTitleDisplayClear: () => null,
    issuePtyHandle: vi.fn(() => 'handle'),
    recordPty: vi.fn(() => pty),
    buildPtyStatus: () => ({ agentStatus }),
    sanitizeGroups: () => [],
    pruneGroupLayout: () => null,
    collectTabIds: () => new Set()
  } as unknown as RuntimeMobileSessionProjectionHost
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one terminal tab is the only snapshot field this projection path reads.
  const snapshot = {
    worktree: 'workspace',
    publicationEpoch: 'headless:epoch',
    tabs: [
      {
        type: 'terminal',
        id: 'tab::leaf',
        parentTabId: 'tab',
        leafId: 'leaf',
        title: 'Claude',
        isActive: true
      }
    ]
  } as RuntimeMobileSessionTabsSnapshot
  return projectRuntimeMobileSessionTabs(snapshot, host).tabs[0]
}

describe('a Claude terminal tab on the phone', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('carries the host deadline of a settled live local Claude pane', () => {
    expect(projectTerminal({ ttlMs: TTL_MS })).toMatchObject({
      promptCacheExpiresAt: NOW - 60_000 + TTL_MS
    })
  })

  it.each([
    ['an older host with no lifetime', {}],
    ['the timer turned off', { ttlMs: 0 }],
    ['a pane behind an SSH connection', { ttlMs: TTL_MS, connectionId: 'ssh-1' }],
    ['a pane with no live process', { ttlMs: TTL_MS, connected: false }],
    ['a turn still running', { ttlMs: TTL_MS, status: { state: 'working' as const } }],
    ['another agent', { ttlMs: TTL_MS, status: { agentType: 'codex' as const } }],
    ['an expired cache', { ttlMs: TTL_MS, status: { stateStartedAt: NOW - TTL_MS } }]
  ])('carries no deadline for %s', (_label, options) => {
    expect(projectTerminal(options)).not.toHaveProperty('promptCacheExpiresAt')
  })
})
