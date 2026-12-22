// The host's status row takes its state clock from the summary's `statusStartedAt`, the session's
// own lifecycle clock, so `worktree ps`, mobile and the dashboard date a parent the way the sidebar
// does. An older summary without the clock keeps the ingest's own continuity rule.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../shared/agent-session-wire'
import type { AgentChildWorkEvidence } from '../../shared/agent-status-child-work-evidence'
import {
  makeStructuredAgentStatusSubject,
  type AgentStatusStructuredSessionSubject
} from '../../shared/agent-status-subject'
import { isFreshNonDoneAgentStatus } from '../../shared/agent-status-freshness'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../shared/structured-agent-session-projection'
import { AgentHookServer, _internals } from './server'
import { PANE } from './server.test-fixtures'
import { disposeHookRig, startHookServer, tempDir } from './server-hook-rig.test-fixture'

const SESSION = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const SUBJECT = makeStructuredAgentStatusSubject(
  {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'repo-1::/workspace/app',
    workspaceKind: 'git-worktree'
  },
  SESSION
)
const FOLDER_SUBJECT = makeStructuredAgentStatusSubject(
  {
    executionHostId: 'ssh:build-box',
    wslDistro: null,
    workspaceId: 'workspace-one',
    workspaceKind: 'folder'
  },
  'structured-session-one'
)
const TAB = structuredAgentSessionTabId(SESSION)
const STRUCTURED_PANE = structuredAgentSessionPaneKey(TAB, SESSION)
const OBSERVED_AT = 1_757_030_400_000
const SETTLED = 22_000

/** A child the provider reports live, as the structured producers hand it to the host. */
function liveChild(
  id: string,
  kind: 'agent' | 'command',
  observedAt = OBSERVED_AT
): AgentChildWorkEvidence {
  return {
    type: 'live',
    observedAt,
    child: {
      handle: { idKind: 'task_id', id },
      kind,
      residency: 'background',
      state: 'working',
      stoppable: true
    }
  }
}

function endedChild(id: string): AgentChildWorkEvidence {
  return {
    type: 'ended',
    observedAt: OBSERVED_AT + 1,
    handle: { idKind: 'task_id', id },
    outcome: 'succeeded'
  }
}

function summary(over: Partial<AgentSessionStatusSummary> = {}): AgentSessionStatusSummary {
  return {
    sessionId: SESSION,
    workspaceId: 'repo-1::/workspace/app',
    agent: 'codex',
    status: 'working',
    hostExecutionOwned: true,
    latestPrompt: 'ship the thing',
    model: 'gpt-6-astra',
    toolName: 'shell',
    toolInput: 'sleep 30',
    lastAssistantMessage: 'on it',
    updatedAt: OBSERVED_AT,
    ...over
  }
}

const idleCodex = (over: Partial<AgentSessionStatusSummary> = {}) =>
  summary({
    status: 'idle',
    latestPrompt: 'fan out',
    updatedAt: SETTLED,
    model: undefined,
    toolName: undefined,
    toolInput: undefined,
    lastAssistantMessage: undefined,
    ...over
  })

function folderSummary(
  subject: AgentStatusStructuredSessionSubject = FOLDER_SUBJECT
): AgentSessionStatusSummary {
  return {
    sessionId: subject.sessionId,
    workspaceId: subject.workspaceId,
    agent: 'claude',
    status: 'working',
    hostExecutionOwned: true,
    latestPrompt: 'find the flaky tests',
    updatedAt: 100
  }
}

const STARTED: AgentChildWorkEvidence[] = [
  {
    type: 'live',
    observedAt: 200,
    child: {
      handle: { idKind: 'task_id', id: 'agent-1', runId: 'toolu_1' },
      kind: 'agent',
      residency: 'background',
      state: 'working',
      description: 'Audit the build',
      stoppable: true
    }
  }
]

const BUILD_WATCH = {
  paneKey: PANE,
  connectionId: null,
  payload: {
    state: 'working' as const,
    prompt: 'watch the build',
    agentType: 'claude' as const
  }
}

function publish(server: AgentHookServer, over: Partial<AgentSessionStatusSummary> = {}): void {
  server.ingestStructuredStatus(summary(over), SUBJECT)
}

function children(server: AgentHookServer, evidence: AgentChildWorkEvidence[]): void {
  server.ingestStructuredChildWork(SUBJECT, evidence, 'codex')
}

const current = (server: AgentHookServer) => server.getStatusSnapshot()[0]

beforeEach(() => _internals.resetCachesForTests())

afterEach(() => {
  disposeHookRig()
  vi.restoreAllMocks()
})

describe('structured child-work ingest', () => {
  it('refuses children of a session whose own row the store does not hold', () => {
    const server = new AgentHookServer()
    expect(server.ingestStructuredChildWork(FOLDER_SUBJECT, STARTED, 'claude')).toBeNull()
    expect(server.getStructuredChildWork(FOLDER_SUBJECT)).toEqual([])
    expect(server.getCanonicalStatusSnapshot().parents).toEqual([])
  })

  it('holds a child under the subject its parent row landed under, and leaves that row alone', () => {
    const server = new AgentHookServer()
    const changed = vi.fn()
    server.ingestStructuredStatus(folderSummary(), FOLDER_SUBJECT)
    const rows = server.getStatusSnapshot()
    server.subscribeStatusChanges(changed)
    expect(server.ingestStructuredChildWork(FOLDER_SUBJECT, STARTED, 'claude')).toMatchObject({
      admitted: 1,
      rejected: []
    })
    expect(server.getStructuredChildWork(FOLDER_SUBJECT)).toEqual([
      expect.objectContaining({
        parent: FOLDER_SUBJECT,
        provider: 'claude',
        description: 'Audit the build',
        membership: 'live'
      })
    ])
    // Nothing reads the records yet: every published row is exactly what it was.
    expect(server.getStatusSnapshot()).toEqual(rows)
    expect(changed).not.toHaveBeenCalled()
  })

  it('drops the children with their parent row', () => {
    const server = new AgentHookServer()
    server.ingestStructuredStatus(folderSummary(), FOLDER_SUBJECT)
    server.ingestStructuredChildWork(FOLDER_SUBJECT, STARTED, 'claude')
    server.dropStructuredStatus(FOLDER_SUBJECT)
    expect(server.getStructuredChildWork(FOLDER_SUBJECT)).toEqual([])
    expect(server.getCanonicalStatusSnapshot().children).toEqual([])
  })

  it('keeps sessions apart even when their provider ids collide', () => {
    const server = new AgentHookServer()
    const other = makeStructuredAgentStatusSubject(
      {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'workspace-two',
        workspaceKind: 'git-worktree'
      },
      'structured-session-two'
    )
    server.ingestStructuredStatus(folderSummary(), FOLDER_SUBJECT)
    server.ingestStructuredStatus(folderSummary(other), other)
    server.ingestStructuredChildWork(FOLDER_SUBJECT, STARTED, 'claude')
    server.ingestStructuredChildWork(other, STARTED, 'claude')
    const [first] = server.getStructuredChildWork(FOLDER_SUBJECT)
    const [second] = server.getStructuredChildWork(other)
    expect(first.childWorkId).not.toBe(second.childWorkId)
    server.ingestStructuredChildWork(other, [{ type: 'session-ended', observedAt: 300 }], 'claude')
    expect(server.getStructuredChildWork(other)).toEqual([
      expect.objectContaining({ childWorkId: second.childWorkId, outcome: 'unknown' })
    ])
    expect(server.getStructuredChildWork(FOLDER_SUBJECT)).toEqual([first])
  })

  // A quit stops hook ingress before the chat teardown decides which chats to offer to resume,
  // and that decision reads these records: a chat whose only work was a background command or a
  // subagent was otherwise never offered.
  it('keeps the children readable through a quit stop', () => {
    const server = new AgentHookServer()
    server.ingestStructuredStatus(folderSummary(), FOLDER_SUBJECT)
    server.ingestStructuredChildWork(FOLDER_SUBJECT, STARTED, 'claude')
    server.stop({ keepStatus: true })
    expect(server.getStructuredChildWorkViews(FOLDER_SUBJECT)).toEqual([
      expect.objectContaining({ description: 'Audit the build', state: 'working' })
    ])
    server.stop()
    expect(server.getStructuredChildWorkViews(FOLDER_SUBJECT)).toEqual([])
  })

  it('rejects an address that names no session', () => {
    const server = new AgentHookServer()
    expect(() =>
      server.ingestStructuredChildWork({ ...FOLDER_SUBJECT, sessionId: '' }, STARTED, 'claude')
    ).toThrow('Structured child work requires its exact owner subject')
  })
})

describe("the host row's state clock", () => {
  it("dates a subagent's approval at the ask, and the parent's completion where it was", () => {
    const server = new AgentHookServer()
    server.ingestStructuredStatus(idleCodex({ statusStartedAt: SETTLED }), SUBJECT)
    server.ingestStructuredStatus(
      idleCodex({ status: 'attention', statusStartedAt: 27_000, updatedAt: 27_000 }),
      SUBJECT
    )
    expect(current(server)).toMatchObject({
      state: 'blocked',
      stateStartedAt: 27_000,
      mainAgent: { state: 'blocked', stateStartedAt: 27_000 }
    })

    server.ingestStructuredStatus(
      idleCodex({ statusStartedAt: SETTLED, updatedAt: 28_500 }),
      SUBJECT
    )
    expect(current(server)).toMatchObject({
      state: 'done',
      stateStartedAt: SETTLED,
      mainAgent: { state: 'done', stateStartedAt: SETTLED }
    })
  })

  it('settles a row child work held open on the parent clock, not the last child row', () => {
    const server = new AgentHookServer()
    server.ingestStructuredStatus(
      idleCodex({ status: 'working', statusStartedAt: 10_000, updatedAt: 10_000 }),
      SUBJECT
    )
    // The row reads child liveness from the host's records, not the summary's task list.
    server.ingestStructuredChildWork(SUBJECT, [liveChild('child-1', 'agent', 23_000)], 'codex')
    server.ingestStructuredStatus(
      idleCodex({ statusStartedAt: SETTLED, updatedAt: 24_000 }),
      SUBJECT
    )
    expect(current(server)).toMatchObject({ state: 'working', stateStartedAt: 10_000 })

    server.ingestStructuredChildWork(
      SUBJECT,
      [
        {
          type: 'ended',
          observedAt: 25_000,
          handle: { idKind: 'task_id', id: 'child-1' },
          outcome: 'succeeded'
        }
      ],
      'codex'
    )
    server.ingestStructuredStatus(
      idleCodex({ statusStartedAt: SETTLED, updatedAt: 26_000 }),
      SUBJECT
    )
    expect(current(server)).toMatchObject({ state: 'done', stateStartedAt: SETTLED })
  })

  it("keeps the ingest's own continuity for an older host's summary, which carries no clock", () => {
    const server = new AgentHookServer()
    server.ingestStructuredStatus(idleCodex(), SUBJECT)
    server.ingestStructuredStatus(idleCodex({ status: 'attention', updatedAt: 27_000 }), SUBJECT)
    server.ingestStructuredStatus(idleCodex({ updatedAt: 28_500 }), SUBJECT)
    expect(current(server)).toMatchObject({
      state: 'done',
      stateStartedAt: 28_500,
      mainAgent: { state: 'done', stateStartedAt: 28_500 }
    })
  })
})

describe('AgentHookServer ingestStructuredStatus', () => {
  it('stores the projection as a row under the pane key the renderer derives', () => {
    const server = new AgentHookServer()
    publish(server)

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: STRUCTURED_PANE,
        tabId: TAB,
        worktreeId: 'repo-1::/workspace/app',
        connectionId: null,
        state: 'working',
        agentType: 'codex',
        prompt: 'ship the thing',
        model: 'gpt-6-astra',
        toolName: 'shell',
        toolInput: 'sleep 30',
        lastAssistantMessage: 'on it',
        structuredHost: 'owned',
        // The journal clock, not the ingest clock: a restart's republish is not new evidence.
        evidenceObservedAt: OBSERVED_AT,
        stateStartedAt: OBSERVED_AT
      })
    ])
    expect(current(server)?.observation?.origin).toBe('structured')
  })

  // The same mapping the sidebar applies, so the two surfaces cannot disagree about one session.
  it('maps attention to blocked and idle to done', () => {
    const server = new AgentHookServer()
    publish(server, { status: 'attention' })
    expect(current(server)?.state).toBe('blocked')
    publish(server, { status: 'idle', updatedAt: OBSERVED_AT + 1 })
    expect(current(server)?.state).toBe('done')
  })

  it("folds the host's live child records into an idle session the way the hook lane folds a roster", () => {
    const server = new AgentHookServer()
    publish(server, { status: 'idle' })
    children(server, [liveChild('child-1', 'agent')])
    publish(server, { status: 'idle', updatedAt: OBSERVED_AT + 1 })
    expect(current(server)).toMatchObject({ state: 'working' })
    expect(current(server)).not.toHaveProperty('workingMode')

    children(server, [endedChild('child-1'), liveChild('shell-1', 'command')])
    publish(server, { status: 'idle', updatedAt: OBSERVED_AT + 2 })
    expect(current(server)).toMatchObject({
      state: 'working',
      workingMode: 'monitoring'
    })

    children(server, [endedChild('shell-1')])
    publish(server, { status: 'idle', updatedAt: OBSERVED_AT + 3 })
    expect(current(server)).toMatchObject({ state: 'done' })
    expect(current(server)).not.toHaveProperty('workingMode')
  })

  // The summary's task list is derived from these records for older clients; the row reads the
  // records themselves, so a list that disagrees with them cannot hold the parent open.
  it("reads child liveness from the host's records, never from the summary's task list", () => {
    const server = new AgentHookServer()
    publish(server, {
      status: 'idle',
      backgroundTasks: [{ id: 'child-1', kind: 'agent', state: 'working' }]
    })
    expect(current(server)).toMatchObject({ state: 'done' })
  })

  // The timer beside the row belongs to the state it labels: monitoring that becomes a real turn
  // must not report the watch loop's age as how long the agent has been working.
  it('restarts the state clock when monitoring becomes a real turn', () => {
    const server = new AgentHookServer()
    publish(server, { status: 'idle' })
    children(server, [liveChild('shell-1', 'command')])
    publish(server, { status: 'idle' })
    expect(current(server)).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      stateStartedAt: OBSERVED_AT
    })

    publish(server, { status: 'working', updatedAt: OBSERVED_AT + 2_700_000 })
    expect(current(server)).toMatchObject({
      state: 'working',
      stateStartedAt: OBSERVED_AT + 2_700_000
    })
    expect(current(server)).not.toHaveProperty('workingMode')
  })

  // `summary.updatedAt` is the journal's last activity, which a background-task edge does not
  // advance. Dating the row by it aged a genuinely live monitoring session past the 30-minute
  // staleness window every reader applies, so freshness is stamped when this host observed it.
  it('dates a task edge by when the host saw it, not by the journal clock', () => {
    const server = new AgentHookServer()
    const before = Date.now()
    publish(server, { status: 'idle', updatedAt: OBSERVED_AT })
    children(server, [liveChild('shell-1', 'command')])
    publish(server, { status: 'idle', updatedAt: OBSERVED_AT })
    const row = current(server)
    expect(row).toMatchObject({ state: 'working', workingMode: 'monitoring' })
    expect(row?.evidenceObservedAt).toBeGreaterThanOrEqual(before)
    expect(isFreshNonDoneAgentStatus({ ...row!, updatedAt: row!.evidenceObservedAt! })).toBe(true)
  })

  it('marks a session whose provider child is gone as held, not owned', () => {
    const server = new AgentHookServer()
    publish(server, { hostExecutionOwned: undefined })
    expect(current(server)?.structuredHost).toBe('held')
  })

  it('keeps the state start while later evidence of the same state arrives', () => {
    const server = new AgentHookServer()
    publish(server)
    publish(server, { toolName: 'read', updatedAt: OBSERVED_AT + 5_000 })

    expect(current(server)).toMatchObject({
      toolName: 'read',
      evidenceObservedAt: OBSERVED_AT + 5_000,
      stateStartedAt: OBSERVED_AT
    })
  })

  // Null status means no turn has been persisted; the chat shows nothing, so neither does this.
  it('holds no row for a session without a persisted turn, and drops one that regresses to none', () => {
    const server = new AgentHookServer()
    publish(server, { status: null })
    expect(server.getStatusSnapshot()).toEqual([])

    publish(server)
    publish(server, { status: null })
    expect(server.getStatusSnapshot()).toEqual([])
  })

  // The resume-identity remnant a dismissed PTY pane keeps exists so the agent can be resumed in
  // that pane. A structured session has no pane, and the record store owns its resume identity —
  // so a remnant here would be an unclearable row that every null-status publish re-minted.
  it('leaves no resume-identity remnant behind, even carrying a provider session', () => {
    const server = new AgentHookServer()
    publish(server, { providerSession: { key: 'session_id', id: 'codex-thread-1' } })
    expect(current(server)?.providerSession).toEqual({
      key: 'session_id',
      id: 'codex-thread-1'
    })

    server.dropStructuredStatus(SUBJECT)
    expect(server.getStatusSnapshot()).toEqual([])
  })

  // Structured rows are never serialized, so persisting one could only rewrite the file already
  // on disk — once per debounce window for the whole of every streaming chat.
  // "Exactly one writer per pane key" has to hold for deletes too: the renderer's feed bridge owns
  // this pane, so a pane-status-clear would be main reaching into a row it does not write.
  it('drops the row without sending the renderer a clear for a pane it does not write', () => {
    const server = new AgentHookServer()
    const cleared: unknown[] = []
    const dropped: string[] = []
    server.setPaneStatusClearListener((clear) => cleared.push(clear))
    server.subscribeStatusDrop((paneKey) => dropped.push(paneKey))

    publish(server)
    server.dropStructuredStatus(SUBJECT)

    expect(server.getStatusSnapshot()).toEqual([])
    expect(cleared).toEqual([])
    expect(dropped).toEqual([STRUCTURED_PANE])
  })

  it('leaves a hook-reported pane alone', () => {
    const server = new AgentHookServer()
    server.ingestTerminalStatus(BUILD_WATCH)
    publish(server)

    const byPane = new Map(server.getStatusSnapshot().map((row) => [row.paneKey, row]))
    expect(byPane.get(PANE)?.structuredHost).toBeUndefined()
    expect(byPane.get(STRUCTURED_PANE)?.structuredHost).toBe('owned')
  })
})

describe('structured rows and last-status.json', () => {
  let userDataPath: string

  beforeEach(() => {
    userDataPath = tempDir('quirky-structured-status-')
  })

  function lastStatusPath(): string {
    return join(userDataPath, 'agent-hooks', 'last-status.json')
  }

  // The journal is the durable truth and the host republishes on restore; a persisted copy would
  // hydrate as unconfirmed and fight that republish.
  it('are never written, while hook rows still are', async () => {
    const server = await startHookServer({ env: 'production', userDataPath })
    server.ingestTerminalStatus(BUILD_WATCH)
    publish(server)
    server.flushStatusPersistSync()
    server.stop()

    const file = JSON.parse(readFileSync(lastStatusPath(), 'utf8')) as {
      entries: Record<string, unknown>
    }
    expect(Object.keys(file.entries)).toEqual([PANE])

    const restored = await startHookServer({ env: 'production', userDataPath })
    expect(restored.getStatusSnapshot().map((row) => row.paneKey)).toEqual([PANE])
  })

  it('are dropped on hydrate if some other writer put one on disk', async () => {
    mkdirSync(join(userDataPath, 'agent-hooks'), { recursive: true })
    writeFileSync(
      lastStatusPath(),
      JSON.stringify({
        version: 2,
        entries: {
          [STRUCTURED_PANE]: {
            paneKey: STRUCTURED_PANE,
            tabId: TAB,
            connectionId: null,
            receivedAt: Date.now(),
            stateStartedAt: Date.now(),
            structuredHost: 'owned',
            payload: { state: 'working', prompt: 'ship the thing', agentType: 'codex' }
          }
        }
      })
    )
    const server = await startHookServer({ env: 'production', userDataPath })
    expect(server.getStatusSnapshot()).toEqual([])
  })
})

describe('the main agent fact on a structured row', () => {
  it('publishes the main agent beside the folded state, on the journal clock with continuity', () => {
    const server = new AgentHookServer()
    publish(server, { status: 'idle' })
    children(server, [liveChild('c', 'agent')])
    publish(server, { status: 'idle' })
    expect(current(server)).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done', stateStartedAt: OBSERVED_AT }
    })
    expect(current(server)?.mainAgent).not.toHaveProperty('outcome')

    // The main agent is still done while its child drains: the main agent's clock does not move.
    children(server, [endedChild('c')])
    publish(server, { status: 'idle', updatedAt: OBSERVED_AT + 5, turnOutcome: 'failure' })
    expect(current(server)).toMatchObject({
      state: 'done',
      stateStartedAt: OBSERVED_AT + 5,
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: OBSERVED_AT }
    })

    publish(server, { status: 'working', updatedAt: OBSERVED_AT + 9 })
    expect(current(server)?.mainAgent).toEqual({
      state: 'working',
      stateStartedAt: OBSERVED_AT + 9
    })
  })

  it('reaches the enriched fanout every legacy subscriber reads', () => {
    const server = new AgentHookServer()
    const enriched = vi.fn()
    server.subscribeEnrichedStatus(enriched)
    publish(server, { status: 'idle', turnOutcome: 'cancellation' })
    expect(enriched).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: STRUCTURED_PANE,
        payload: expect.objectContaining({
          state: 'done',
          mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: OBSERVED_AT }
        })
      })
    )
  })
})
