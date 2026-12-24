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
import { OrchestrationDb } from '../runtime/orchestration/db'
import { createRootDispatch } from '../runtime/orchestration/db/root-dispatch-test-fixture'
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

function setup(connectionId: string | null, workspaceId = FLOATING_TERMINAL_WORKTREE_ID) {
  const { ledger, dispose } = sourceTestLedger()
  const orchestrationDb = new OrchestrationDb(':memory:')
  let terminalTitle = NAME
  let terminalHandle = 'term_digest'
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
    getDb: () => orchestrationDb,
    getHandleRecord: (handle) =>
      handle === terminalHandle
        ? { worktreeId: workspaceId, tabId: 'tab-digest', ptyId: 'pty-digest' }
        : undefined,
    getPtyAgents: () => ({ launchAgent: 'claude', connectionId }),
    getTerminalPaneKey: () => PANE,
    getWorkspaceSession: (id) =>
      id === workspaceId
        ? {
            tabsByWorktree: {
              [id]: [{ id: 'tab-digest', title: 'Claude', customTitle: terminalTitle }]
            }
          }
        : undefined,
    getGeneratedTitlesEnabled: () => false,
    getAgentStatusSnapshotForPane: () => [],
    getTrackedTitle: () => null
  })
  const runtime = {
    orchestrationSenderNames: names,
    getTerminalHandleForPaneKey: (paneKey: string) => (paneKey === PANE ? terminalHandle : null),
    agentTransitions: { subscribe: () => () => {} },
    workspaceLayoutReads: { onLayoutOperationCommitted: () => () => {} },
    listManagedWorktrees: async () => ({ worktrees: [] })
  }
  const store = {
    getRepo: (id: string) => (id === 'digest' ? { displayName: 'Digest' } : undefined),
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
    orchestrationDb,
    nameTerminal: (title: string) => {
      terminalTitle = title
    },
    reissueTerminal: () => {
      terminalHandle = 'term_digest_reissued'
    },
    close: () => {
      stopAsks()
      stop()
      db.close()
      orchestrationDb.close()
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
  it.each([
    { workspaceId: FLOATING_TERMINAL_WORKTREE_ID, connectionId: null, renamed: false },
    { workspaceId: FOLDER, connectionId: null, renamed: false },
    { workspaceId: 'digest::/worktrees/mute-repo', connectionId: 'remote', renamed: false },
    { workspaceId: FOLDER, connectionId: null, renamed: true }
  ])(
    'names a dispatched worker question in $workspaceId (renamed: $renamed)',
    async ({ workspaceId, connectionId, renamed }) => {
      const rig = setup(connectionId, workspaceId)
      try {
        const run = rig.orchestrationDb.createRun({
          objective: 'Mute a repository for a while',
          coordinatorHandle: 'term_coord',
          coordinatorPaneKey: null
        })
        const task = rig.orchestrationDb.createTask({
          runId: run.id,
          spec: 'Implement repository muting in the digest.',
          taskTitle: 'Mute a repository for a while',
          ...(connectionId ? { displayName: 'Digest repository mute' } : {})
        })
        createRootDispatch(rig.orchestrationDb, task.id, 'term_digest', PANE)
        rig.nameTerminal(renamed ? 'My digest worker' : `worker-${task.id}`)
        rig.reissueTerminal()
        const name = renamed
          ? 'My digest worker'
          : connectionId
            ? 'Digest repository mute'
            : 'Mute a repository for a while'
        const { askId } = await rig.registry.register(
          { questions: [{ id: 'merge', type: 'text', question: QUESTION }] },
          { paneKey: PANE, worktreeId: workspaceId },
          { requestId: 'worker-mute-question' }
        )
        expect(rig.ledger.snapshot()).toEqual([
          expect.objectContaining({
            title: QUESTION,
            originalText: QUESTION,
            source: expect.objectContaining({ id: askId, worktreeId: workspaceId }),
            origin: expect.objectContaining({
              paneKey: PANE,
              workspaceLabel:
                workspaceId === FLOATING_TERMINAL_WORKTREE_ID
                  ? name
                  : workspaceId === FOLDER
                    ? 'Digest home'
                    : 'mute-repo',
              agentLabel: workspaceId === FLOATING_TERMINAL_WORKTREE_ID ? null : name,
              projectLabel: workspaceId === FLOATING_TERMINAL_WORKTREE_ID ? null : 'Digest'
            })
          })
        ])
        expect(
          rig.registry.answer(askId, { merge: { value: 'Keep open', source: 'input' } }, [])
        ).toEqual({ committed: true })
        await expect(
          rig.registry.waitChunk(askId, 0, new AbortController().signal)
        ).resolves.toMatchObject({
          status: 'answered',
          askId,
          answers: { merge: { value: 'Keep open', source: 'input' } }
        })
        expect(rig.ledger.snapshot()).toEqual([])
      } finally {
        rig.close()
      }
    }
  )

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
