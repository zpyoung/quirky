import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session-record.test-fixture'
import { testQuirkySessionId } from '../../shared/quirky-session-address-test-fixture'
import { finishedTurnOfferInput } from '../avatar/avatar-offer-inputs'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import { offerAsksToAvatar } from '../fork-ask-question-tool/ask-avatar-offer'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { RuntimeOrchestrationSenderNames } from '../runtime/runtime-orchestration-sender-names'
import { setNeedsYouLedger } from './needs-you-ledger'
import { startNeedsYouSources } from './needs-you-sources'
import { sourceTestLedger } from './sources/source-test-ledger.test-fixture'

vi.mock('../github/pr-refresh-coordinator', () => ({ enqueuePRRefresh: vi.fn() }))
vi.mock('../runtime/structured-agent-session-runtime', () => ({
  onStructuredAgentSessionHostInstalled: () => () => {}
}))
const host = vi.hoisted(() => ({ current: {} }))
vi.mock('../native-chat/agent-session-wire/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => host.current
}))

const PANE = 'tab-digest:leaf-coordinator'
const CHAT = testQuirkySessionId('4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const FOLDER = 'folder:digest-home'
const QUESTION = 'The digest changes are ready. How should they be merged?'
const NAME = 'Days waiting for me · Coordinator'

function setup(connectionId: string | null) {
  const { ledger, dispose } = sourceTestLedger()
  setNeedsYouLedger(ledger)
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: CHAT }))
  host.current = {
    subscribeTurnCompletions: () => () => {},
    deps: {
      store: {
        getRecord: (id: string) =>
          id === CHAT
            ? {
                ...record,
                conversationName: NAME,
                location: { ...record.location, workspaceId: FOLDER }
              }
            : null,
        listRecords: () => []
      }
    }
  }
  const names = new RuntimeOrchestrationSenderNames({
    getDb: () => null,
    getHandleRecord: (handle) =>
      handle === 'term_digest'
        ? { worktreeId: FLOATING_TERMINAL_WORKTREE_ID, tabId: 'tab-digest', ptyId: 'pty-digest' }
        : undefined,
    getPtyAgents: () => ({ launchAgent: 'claude', connectionId }),
    getTerminalPaneKey: () => PANE,
    getWorkspaceSession: (id) =>
      id === FLOATING_TERMINAL_WORKTREE_ID
        ? { tabsByWorktree: { [id]: [{ id: 'tab-digest', title: 'Claude', customTitle: NAME }] } }
        : undefined,
    getGeneratedTitlesEnabled: () => false,
    getAgentStatusSnapshotForPane: () => [],
    getTrackedTitle: () => null
  })
  const runtime = {
    orchestrationSenderNames: names,
    getTerminalHandleForPaneKey: (paneKey: string) => (paneKey === PANE ? 'term_digest' : null),
    agentTransitions: { subscribe: () => () => {} },
    workspaceLayoutReads: { onLayoutOperationCommitted: () => () => {} },
    listManagedWorktrees: async () => ({ worktrees: [] })
  }
  const store = {
    getRepo: () => undefined,
    getRepos: () => [],
    getGitHubCache: () => ({ pr: {} }),
    getWorktreeMeta: () => undefined,
    getFolderWorkspaces: () => [
      { id: 'digest-home', name: 'Digest home', projectGroupId: 'digest' }
    ],
    getProjectGroups: () => [{ id: 'digest', name: 'Digest' }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime supplies source startup and the real sender-name resolver; no terminal transitions are emitted.
  const sourceRuntime = runtime as unknown as QuirkyRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: source startup reads only the workspace catalog and PR cache supplied here.
  const stop = startNeedsYouSources(sourceRuntime, store as unknown as Store)
  const db = new AskDb(':memory:')
  const registry = new AskRegistry(db)
  const stopAsks = offerAsksToAvatar(
    registry,
    (askId) => db.getAsk(askId)?.request_id ?? null,
    (askId) => registry.sourceSessionIdFor(askId)
  )
  return {
    ledger,
    registry,
    close: () => {
      stopAsks()
      stop()
      db.close()
      setNeedsYouLedger(null)
      dispose()
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the name behind an agent question', () => {
  it('keeps the conversation name on a finished report after its chat is gone', () => {
    const rig = setup(null)
    try {
      const report = finishedTurnOfferInput({
        sessionId: CHAT,
        turnId: 'turn-1',
        workspaceId: FOLDER
      })
      rig.ledger.record(report)
      expect(rig.ledger.recent(Date.now())[0]).toMatchObject({
        state: 'resolved',
        title: 'An agent has a report ready',
        origin: { agentLabel: NAME, workspaceLabel: 'Digest home', projectLabel: 'Digest' }
      })
      host.current = {}
      expect(rig.ledger.recent(Date.now())[0]).toMatchObject({
        title: 'An agent has a report ready',
        origin: { agentLabel: NAME, workspaceLabel: 'Digest home', projectLabel: 'Digest' }
      })
    } finally {
      rig.close()
    }
  })
  it.each([null, 'remote'])(
    'names a floating terminal on host %s without changing its question or answer',
    async (connectionId) => {
      const rig = setup(connectionId)
      try {
        const { askId } = await rig.registry.register(
          { questions: [{ id: 'merge', type: 'text', question: QUESTION }] },
          { paneKey: PANE, worktreeId: FLOATING_TERMINAL_WORKTREE_ID },
          { requestId: 'digest-merge' }
        )
        expect(rig.ledger.snapshot()).toEqual([
          expect.objectContaining({
            title: QUESTION,
            source: expect.objectContaining({ id: askId }),
            origin: expect.objectContaining({ workspaceLabel: NAME, paneKey: PANE }),
            counted: true
          })
        ])
        rig.registry.answer(
          askId,
          { merge: { value: 'Keep both pull requests open', source: 'input' } },
          []
        )
        expect(rig.ledger.snapshot()).toEqual([])
      } finally {
        rig.close()
      }
    }
  )

  it('names a native chat with no terminal pane and keeps its folder and project', async () => {
    const rig = setup(null)
    try {
      await rig.registry.register(
        { questions: [{ id: 'merge', type: 'text', question: QUESTION }] },
        { paneKey: null, worktreeId: FOLDER, sourceSessionId: CHAT },
        { requestId: 'digest-chat-merge' }
      )
      expect(rig.ledger.snapshot()).toEqual([
        expect.objectContaining({
          title: QUESTION,
          origin: expect.objectContaining({
            agentLabel: NAME,
            workspaceLabel: 'Digest home',
            projectLabel: 'Digest',
            workspaceKind: 'folder-workspace',
            paneKey: null
          })
        })
      ])
    } finally {
      rig.close()
    }
  })
})
