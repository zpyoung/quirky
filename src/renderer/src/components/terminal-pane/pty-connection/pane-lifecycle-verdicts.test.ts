import { describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session-resume'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { TerminalLayoutSnapshot, TerminalTab } from '../../../../../shared/terminal-tab-types'
import type { WorktreeDeleteState } from '@/store/slices/worktree-delete-state-types'
import { shouldRetainDisposedPaneSpawn } from './disposed-spawn-retention'
import {
  hasEmptyReattachRetireEvidence,
  isHibernationDoneRecord
} from './empty-reattach-retire-evidence'
import type { ColdRestoreAgentResumeStartup } from './fresh-spawn-types'
import { shouldIgnoreStalePanePtyLayoutBinding } from './pane-pty-layout-binding'
import { isSshSessionGoneError } from './pty-connect-limits'
import { noteArmsHibernatedPaneWake } from './pty-exit-hibernate'
import { resolveTerminalTabId } from './terminal-tab-id'

function note(overrides: Partial<SleepingAgentSessionRecord> = {}): SleepingAgentSessionRecord {
  return {
    paneKey: 'tab-1:leaf-1',
    worktreeId: 'wt-1',
    agent: 'codex',
    providerSession: { key: 'session_id', id: 'conv-1' },
    prompt: '',
    state: 'done',
    capturedAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

const WT = 'wt'
const TAB = 'tab-a'
const LEAF = '11111111-1111-4111-8111-111111111111'
const OTHER_LEAF = '22222222-2222-4222-8222-222222222222'

function tab(id: string): TerminalTab {
  return {
    id,
    ptyId: null,
    worktreeId: WT,
    title: 'Terminal 1',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function layout(leafId: string): TerminalLayoutSnapshot {
  return { root: { type: 'leaf', leafId }, activeLeafId: leafId, expandedLeafId: null }
}

function state(overrides: {
  tabs?: Record<string, TerminalTab[]>
  layouts?: Record<string, TerminalLayoutSnapshot>
  deleting?: Record<string, WorktreeDeleteState>
}) {
  return {
    tabsByWorktree: overrides.tabs ?? { [WT]: [tab(TAB)] },
    terminalLayoutsByTabId: overrides.layouts ?? {},
    deleteStateByWorktreeId: overrides.deleting ?? {}
  }
}

const deleting: WorktreeDeleteState = {
  isDeleting: true,
  error: null,
  canForceDelete: false,
  forceDeleteReason: null
}

describe('shouldRetainDisposedPaneSpawn', () => {
  it('keeps the PTY for a tab that still exists and has no layout root yet', () => {
    expect(shouldRetainDisposedPaneSpawn(state({}), WT, TAB, LEAF)).toBe(true)
  })

  it('keeps the PTY when the layout still names the leaf', () => {
    expect(
      shouldRetainDisposedPaneSpawn(state({ layouts: { [TAB]: layout(LEAF) } }), WT, TAB, LEAF)
    ).toBe(true)
  })

  it('kills the PTY when the tab is gone from every worktree', () => {
    expect(
      shouldRetainDisposedPaneSpawn(state({ tabs: { [WT]: [tab('other-tab')] } }), WT, TAB, LEAF)
    ).toBe(false)
  })

  it('kills the PTY when the leaf was removed from the layout', () => {
    expect(
      shouldRetainDisposedPaneSpawn(
        state({ layouts: { [TAB]: layout(OTHER_LEAF) } }),
        WT,
        TAB,
        LEAF
      )
    ).toBe(false)
  })

  it('kills the PTY when its worktree is being deleted even though the tab is still listed', () => {
    expect(
      shouldRetainDisposedPaneSpawn(state({ deleting: { [WT]: deleting } }), WT, TAB, LEAF)
    ).toBe(false)
    expect(
      shouldRetainDisposedPaneSpawn(state({ deleting: { other: deleting } }), WT, TAB, LEAF)
    ).toBe(true)
  })

  it('keeps the PTY while its worktree is only queued behind other deletes', () => {
    expect(
      shouldRetainDisposedPaneSpawn(
        state({ deleting: { [WT]: { ...deleting, phase: 'queued' } } }),
        WT,
        TAB,
        LEAF
      )
    ).toBe(true)
  })

  it.each(['local', 'ssh:target', 'runtime:paired'] as const)(
    'retires a disposed spawn when its %s workspace is being deleted',
    (executionHostId) => {
      const deletingState = state({
        deleting: { [composeWorktreeHostIdentity(executionHostId, WT)]: deleting }
      })

      expect(shouldRetainDisposedPaneSpawn(deletingState, WT, TAB, LEAF, executionHostId)).toBe(
        false
      )
      expect(shouldRetainDisposedPaneSpawn(deletingState, WT, TAB, LEAF, 'ssh:other-target')).toBe(
        true
      )
    }
  )

  it('keeps legacy deletion entries scoped to their recorded execution host', () => {
    const deletingState = state({
      deleting: { [WT]: { ...deleting, executionHostId: 'ssh:target' } }
    })

    expect(shouldRetainDisposedPaneSpawn(deletingState, WT, TAB, LEAF, 'ssh:target')).toBe(false)
    expect(shouldRetainDisposedPaneSpawn(deletingState, WT, TAB, LEAF, 'ssh:other-target')).toBe(
      true
    )
    expect(
      shouldRetainDisposedPaneSpawn(state({ deleting: { [WT]: deleting } }), WT, TAB, LEAF, 'local')
    ).toBe(false)
  })

  it('finds the tab under a worktree other than the one it was opened in', () => {
    expect(
      shouldRetainDisposedPaneSpawn(state({ tabs: { [WT]: [], other: [tab(TAB)] } }), WT, TAB, LEAF)
    ).toBe(true)
  })
})

function resumeStartup(
  record: SleepingAgentSessionRecord | null,
  useLiveEntry = false
): ColdRestoreAgentResumeStartup {
  return {
    command: 'codex resume conv-1',
    agent: 'codex',
    resumeProviderSession: { key: 'session_id', id: 'conv-1' },
    launchConfig: { agentArgs: '', agentEnv: {} },
    launchToken: 'token-1',
    useLiveEntry,
    hasSleepingRecord: record !== null,
    sleepingRecordEntry: record ? { paneKey: record.paneKey, record } : null
  }
}

const WORKTREE_SLEEP_DONE = note({ origin: 'worktree-sleep' })

describe('isHibernationDoneRecord', () => {
  it.each([
    ['a legacy originless done note', true, note()],
    ['a worktree-sleep done note', true, WORKTREE_SLEEP_DONE],
    ['a live done note (the idle anchor of a running pane)', false, note({ origin: 'live' })],
    [
      'a live done note marked not interrupted',
      false,
      note({ origin: 'live', interrupted: false })
    ],
    ['a quit done note', false, note({ origin: 'quit' })],
    [
      'a worktree-sleep note still working',
      false,
      note({ origin: 'worktree-sleep', state: 'working' })
    ]
  ])('%s -> %s', (_label, expected, record) => {
    expect(isHibernationDoneRecord(record)).toBe(expected)
  })
})

describe('hasEmptyReattachRetireEvidence', () => {
  it.each([
    ['a local pty', 'local-pty-1'],
    ['a local daemon session id', 'wt-1@@daemon-session-1']
  ])('retires %s under a hibernation done note', (_label, ptyId) => {
    expect(hasEmptyReattachRetireEvidence(ptyId, resumeStartup(WORKTREE_SLEEP_DONE))).toBe(true)
  })

  it('never retires a remote runtime pty, whose disconnect leaves the host PTY alive', () => {
    expect(
      hasEmptyReattachRetireEvidence('remote:env-1@@term_1', resumeStartup(WORKTREE_SLEEP_DONE))
    ).toBe(false)
  })

  it.each([
    ['no resume startup', undefined],
    ['a startup resuming the live entry', resumeStartup(WORKTREE_SLEEP_DONE, true)],
    ['a startup without a sleeping note', resumeStartup(null)],
    ['a live done note', resumeStartup(note({ origin: 'live' }))]
  ])('keeps a local pty with %s', (_label, startup) => {
    expect(hasEmptyReattachRetireEvidence('local-pty-1', startup)).toBe(false)
  })
})

describe('noteArmsHibernatedPaneWake', () => {
  it.each([
    ['a hibernation note (worktree-sleep done)', true, note({ origin: 'worktree-sleep' })],
    ['a legacy originless done note', true, note()],
    // Why: #16308's incidental widening, kept; pty-connection-hibernation-wake.test.ts pins its effect.
    ['a finished turn idle anchor (live done)', true, note({ origin: 'live' })],
    ['an interrupted live turn', false, note({ origin: 'live', interrupted: true })],
    [
      'a failed live turn',
      false,
      note({ origin: 'live', mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 1 } })
    ],
    ['a quit capture', false, note({ origin: 'quit' })],
    [
      'a manual-sleep note still working',
      false,
      note({ origin: 'worktree-sleep', state: 'working' })
    ]
  ])('%s -> %s', (_label, expected, record) => {
    expect(noteArmsHibernatedPaneWake(record)).toBe(expected)
  })
})

describe('shouldIgnoreStalePanePtyLayoutBinding', () => {
  it.each([
    [
      'rejects a late write for the old PTY after the tab has moved on',
      { existingPtyId: 'pty-new', nextPtyId: 'pty-old', tabPtyId: 'pty-new' },
      true
    ],
    [
      'allows a live replacement to advance the tab and pane together',
      { existingPtyId: 'pty-old', nextPtyId: 'pty-new', tabPtyId: 'pty-new' },
      false
    ],
    [
      'allows a callback while the tab still owns the callback PTY',
      { existingPtyId: 'pty-new', nextPtyId: 'pty-old', tabPtyId: 'pty-old' },
      false
    ]
  ])('%s', (_name, binding, ignored) => {
    expect(shouldIgnoreStalePanePtyLayoutBinding(binding)).toBe(ignored)
  })
})

// The only gate the renderer has for "retire this pane's binding and cold-restore the agent into a
// fresh shell". Anything it accepts that the relay did not disown puts a second `--resume` on a
// running agent's transcript (docs/reference/ssh-execution-boundary.md).
describe('the renderer verdict that licenses replacing a pane PTY', () => {
  it('accepts the relay answering that this pane PTY is gone', () => {
    expect(isSshSessionGoneError(new Error('SSH_SESSION_EXPIRED: ssh:conn-1@@pty-1'))).toBe(true)
  })

  it.each([
    // The relay found a LIVE PTY under that id belonging to another pane. It observed nothing
    // about this pane's process, and main's own gate already refuses to respawn on it.
    [
      'an identity mismatch, which names a live PTY owned by another pane',
      new Error('SSH_SESSION_EXPIRED: ssh:conn-1@@pty-1 SSH_PTY_IDENTITY_MISMATCH')
    ],
    [
      'an identity mismatch wrapped by the IPC boundary',
      "Error invoking remote method 'pty:spawn': Error: SSH_SESSION_EXPIRED: ssh:conn-1@@pty-1 SSH_PTY_IDENTITY_MISMATCH"
    ],
    // A live PTY whose output delivery needs reopening: it stays unverifiable even if some
    // future caller reintroduces the expiry wording.
    [
      'a source-restore verdict for a PTY the relay just proved alive',
      new Error('SSH_PTY_SOURCE_RESTORE_REQUIRED: ssh:conn-1@@pty-1 checkpointUnavailable')
    ],
    ['a lost link', new Error('SSH connection lost, reconnecting...')],
    ['a request timeout', new Error('Request "pty.attach" timed out after 10000ms')],
    ['a disposed multiplexer', new Error('Multiplexer disposed')]
  ])('refuses %s', (_label, error) => {
    expect(isSshSessionGoneError(error)).toBe(false)
  })
})

describe('resolveTerminalTabId', () => {
  it('maps a unified terminal tab id to its legacy owner id', () => {
    const getTab = vi.fn(() => ({ contentType: 'terminal', entityId: 'legacy-tab' }))

    expect(resolveTerminalTabId({ getTab }, 'unified-tab')).toBe('legacy-tab')
    expect(getTab).toHaveBeenCalledWith('unified-tab')
  })

  it('keeps non-terminal and unknown ids unchanged', () => {
    expect(
      resolveTerminalTabId(
        { getTab: () => ({ contentType: 'editor', entityId: '/tmp/file.ts' }) },
        'editor-tab'
      )
    ).toBe('editor-tab')
    expect(resolveTerminalTabId({}, 'legacy-tab')).toBe('legacy-tab')
  })

  it('keeps an exact terminal owner ahead of a stale unified alias', () => {
    expect(
      resolveTerminalTabId(
        {
          getTab: () => ({ contentType: 'terminal', entityId: 'old-owner' }),
          hasTerminalTab: (tabId) => tabId === 'live-owner'
        },
        'live-owner'
      )
    ).toBe('live-owner')
  })
})
