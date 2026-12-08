import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalItemIdentity,
  AgentJournalToolCallItem,
  AgentJournalTurnScope
} from '../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../shared/agent-session-turn-record'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type {
  PipelineRun,
  StageSessionBinding
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { JournalItemLinkageVisitor } from '../native-chat/agent-session-journal/journal-store-contracts'
import {
  StructuredAgentSessionTurnObserver,
  type TurnObserverJournal,
  type TurnObserverWorkspace
} from '../native-chat/agent-session-wire/structured-agent-session-turn-observer'
import {
  WorkstreamAuthorship,
  authorFamilies,
  isAuthor,
  type AuthorshipSessionInfo
} from './workstream-authorship'

type Row = {
  body: AgentJournalItemBody
  sequence: number
  turnScope: AgentJournalTurnScope
}

class FakeJournal implements TurnObserverJournal {
  readonly rows = new Map<string, Row>()
  epoch = 'epoch-1'
  last = 0

  cursor = () => ({ epoch: this.epoch, sequence: this.last })

  itemBody = (itemId: string) => this.rows.get(itemId)?.body ?? null

  visitItemsWithLinkage = (visit: JournalItemLinkageVisitor): void => {
    for (const [itemId, row] of this.rows) {
      visit(itemId, row.sequence, row.body, { turnScope: row.turnScope })
    }
  }

  appendItem = async (
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    options: { fence: number; turnScope: AgentJournalTurnScope }
  ) => {
    this.put(agentJournalItemKey(identity), body, options.turnScope)
  }

  put(itemId: string, body: AgentJournalItemBody, turnScope: AgentJournalTurnScope): void {
    this.last += 1
    const held = this.rows.get(itemId)
    this.rows.set(itemId, { body, turnScope, sequence: held?.sequence ?? this.last })
  }

  turn(turnId: string, state: 'running' | 'completed'): void {
    this.put(
      `turn-item-${turnId}`,
      agentJournalTurnBody({
        turnId,
        state,
        userItemId: 'user',
        startedAt: 1,
        ...(state === 'completed' ? { completedAt: 2, outcome: 'success' } : {})
      }),
      { kind: 'thread' }
    )
  }

  tool(key: string, turnId: string, call: Omit<AgentJournalToolCallItem, 'kind' | 'callId'>): void {
    this.put(
      key,
      { kind: 'tool-call', callId: key, ...call },
      { kind: 'turn', turnItemId: `turn-item-${turnId}` }
    )
  }
}

const MEMBER_A: WorkspaceKey = 'worktree:wt-a'
const MEMBER_B: WorkspaceKey = 'worktree:wt-b'
const FOLDER_MEMBER: WorkspaceKey = 'folder:docs'
const TRACKED_SINCE = '2026-12-07T10:00:00.000Z'

function makeBinding(overrides: Partial<StageSessionBinding> = {}): StageSessionBinding {
  return {
    sessionId: 'sess-check',
    role: 'check',
    memberKey: MEMBER_A,
    hostId: 'local',
    surface: 'chat',
    agent: 'codex',
    model: 'gpt-5',
    family: 'openai',
    castReason: 'different-family',
    round: 1,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: '2026-12-07T10:05:00.000Z',
    endedAt: null,
    ...overrides
  }
}

function makePipelineRun(bindings: StageSessionBinding[] = []): PipelineRun {
  return {
    id: 'prun_1',
    pipelineId: 'feature',
    definition: {
      id: 'feature',
      name: 'Feature',
      description: '',
      defaultFor: ['task'],
      stages: []
    },
    status: 'running',
    currentStageId: 'review',
    stages: {
      review: {
        stageId: 'review',
        status: 'in-round',
        round: 1,
        attempts: 0,
        relaunches: 0,
        consecutiveCheckErrors: 0,
        extraRounds: 0,
        extraAttempts: 0,
        extraRelaunches: 0,
        castOverrides: {},
        allowPromptOnly: false,
        startingCommitByMember: {},
        sessions: bindings,
        rounds: [],
        verdicts: [],
        gateResults: [],
        gateRun: null,
        checkWrittenPaths: {},
        declaredTest: null,
        lockedTest: null,
        reproTestModifiedByFix: false,
        outputs: {},
        handoffNote: null,
        passedBy: null,
        skippedBy: null,
        skipReason: null,
        openedAt: TRACKED_SINCE,
        finishedAt: null
      }
    },
    orchestratorUnresponsiveSince: null,
    rewakeSentAt: null,
    appliedAt: TRACKED_SINCE,
    updatedAt: TRACKED_SINCE
  }
}

function makeMember(workspaceKey: WorkspaceKey, hostId = 'local'): Member {
  return {
    hostId,
    workspaceKey,
    ownership: 'owned',
    repoIdentity: null,
    branch: 'you/test',
    addedAt: TRACKED_SINCE,
    addedBy: 'orchestrator'
  }
}

function makeWorkstream(
  homeDir: string,
  members: Member[],
  overrides: Partial<Workstream> = {}
): Workstream {
  return {
    id: 'ws1',
    schemaVersion: 1,
    name: 'Test',
    slug: 'test',
    ownerHostId: 'local',
    createdAt: TRACKED_SINCE,
    updatedAt: TRACKED_SINCE,
    archivedAt: null,
    tracker: null,
    branchBase: 'you/test',
    settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: false },
    home: { hostId: 'local', workspaceKey: 'folder:home', folderPath: homeDir },
    orchestrator: {
      agent: 'claude',
      model: 'claude-sonnet-4-5',
      agentSessionId: 'orch-1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    members,
    todos: [],
    activity: [],
    authorship: {},
    authorshipTrackedSince: TRACKED_SINCE,
    ...overrides
  }
}

describe('WorkstreamAuthorship & TurnObserver listener', () => {
  const temps: string[] = []

  afterEach(() => {
    for (const dir of temps.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeFolder(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    temps.push(dir)
    return dir
  }

  function makeGitRepo(prefix = 'quirky-auth-repo-'): {
    dir: string
    git: (...args: string[]) => string
  } {
    const dir = makeFolder(prefix)
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
    git('init', '--quiet')
    git('config', 'user.name', 'Quirky Test')
    git('config', 'user.email', 'quirky@example.test')
    writeFileSync(join(dir, 'app.ts'), 'export const a = 1\n')
    git('add', 'app.ts')
    git('commit', '--quiet', '-m', 'base')
    return { dir, git }
  }

  function createHarness(options: {
    workstream: Workstream
    memberPaths: Map<WorkspaceKey, string>
    workspaces: Map<string, TurnObserverWorkspace | null>
    sessions: Map<string, AuthorshipSessionInfo>
    snapshot?: ConstructorParameters<typeof StructuredAgentSessionTurnObserver>[0]['snapshot']
    changes?: ConstructorParameters<typeof StructuredAgentSessionTurnObserver>[0]['changes']
  }) {
    let current = options.workstream
    const authorship = new WorkstreamAuthorship({
      workstreams: {
        get: () => ({ workstream: structuredClone(current) }),
        activeIds: () => Promise.resolve([current.id]),
        mutate: (_id, change) => {
          const draft = structuredClone(current)
          change(draft)
          current = draft
          return Promise.resolve(structuredClone(draft))
        }
      },
      resolveMemberPath: (member) => options.memberPaths.get(member.workspaceKey) ?? null,
      workspaceKeyForDirectory: (dir) => {
        for (const [key, path] of options.memberPaths) {
          if (path === dir) {
            return key
          }
        }
        return dir === current.home.folderPath ? current.home.workspaceKey : null
      },
      sessionInfo: (sessionId) => options.sessions.get(sessionId) ?? null,
      now: () => Date.parse('2026-12-07T10:10:00.000Z')
    })

    const observer = new StructuredAgentSessionTurnObserver({
      workspace: async (sessionId) => options.workspaces.get(sessionId) ?? null,
      fence: () => 1,
      logger: { warn: vi.fn(), error: vi.fn() },
      snapshot: options.snapshot,
      changes: options.changes,
      turnListener: authorship.turnListener
    })

    const startJournal = (sessionId: string): FakeJournal => {
      const journal = new FakeJournal()
      journal.put('seed', { kind: 'status', text: 'ready', tone: 'muted' }, { kind: 'thread' })
      observer.observe(sessionId, journal)
      return journal
    }

    return {
      authorship,
      observer,
      startJournal,
      getWorkstream: () => current,
      setWorkstream: (next: Workstream) => {
        current = next
      }
    }
  }

  it('records an attributed turn for a member and ignores edits in workstream home or read-only turns', async () => {
    const homeDir = makeFolder('quirky-auth-home-')
    const repoA = makeGitRepo()
    const ws = makeWorkstream(homeDir, [makeMember(MEMBER_A)])
    const harness = createHarness({
      workstream: ws,
      memberPaths: new Map([[MEMBER_A, repoA.dir]]),
      workspaces: new Map([
        ['sess-edit', { directory: repoA.dir, kind: 'git-worktree' }],
        ['sess-readonly', { directory: repoA.dir, kind: 'git-worktree' }],
        ['orch-1', { directory: homeDir, kind: 'folder' }]
      ]),
      sessions: new Map([
        ['sess-edit', { agent: 'claude', model: 'claude-sonnet-4-5' }],
        ['sess-readonly', { agent: 'codex', model: 'gpt-5' }],
        ['orch-1', { agent: 'claude', model: 'claude-opus-4-6' }]
      ])
    })

    // Orchestrator writes in home: never marks MEMBER_A as authored.
    const orchJournal = harness.startJournal('orch-1')
    orchJournal.turn('t-orch', 'running')
    harness.observer.observe('orch-1', orchJournal)
    await harness.observer.idle()
    orchJournal.tool('edit-home', 't-orch', {
      name: 'Edit',
      input: { file_path: join(homeDir, 'plan.md') },
      state: 'completed'
    })
    orchJournal.tool('shell-home', 't-orch', {
      name: 'Bash',
      input: { command: 'echo ok > notes.txt' },
      state: 'completed'
    })
    orchJournal.turn('t-orch', 'completed')
    harness.observer.observe('orch-1', orchJournal)
    await harness.observer.idle()
    await harness.authorship.idle()
    expect(harness.getWorkstream().authorship?.[MEMBER_A]).toBeUndefined()

    // Read-only turn in repoA (even while external edit happens): not an author.
    const readJournal = harness.startJournal('sess-readonly')
    readJournal.turn('t-ro', 'running')
    harness.observer.observe('sess-readonly', readJournal)
    await harness.observer.idle()
    expect(harness.authorship.turnsStartedIn(MEMBER_A)).toBe(1)
    readJournal.tool('read-1', 't-ro', {
      name: 'Read',
      input: { file_path: join(repoA.dir, 'app.ts') },
      state: 'completed'
    })
    readJournal.turn('t-ro', 'completed')
    harness.observer.observe('sess-readonly', readJournal)
    await harness.observer.idle()
    await harness.authorship.idle()
    expect(isAuthor(harness.getWorkstream(), 'sess-readonly')).toBe(false)

    // Attributed edit turn in repoA: recorded with attributed: true.
    const editJournal = harness.startJournal('sess-edit')
    editJournal.turn('t-ed', 'running')
    harness.observer.observe('sess-edit', editJournal)
    await harness.observer.idle()
    expect(harness.authorship.turnsStartedIn(MEMBER_A)).toBe(2)
    writeFileSync(join(repoA.dir, 'app.ts'), 'export const a = 2\n')
    editJournal.tool('edit-a', 't-ed', {
      name: 'Edit',
      input: { file_path: join(repoA.dir, 'app.ts') },
      state: 'completed'
    })
    editJournal.turn('t-ed', 'completed')
    harness.observer.observe('sess-edit', editJournal)
    await harness.observer.idle()
    await harness.authorship.idle()

    expect(isAuthor(harness.getWorkstream(), 'sess-edit')).toBe(true)
    expect(harness.getWorkstream().authorship?.[MEMBER_A]).toEqual([
      {
        sessionId: 'sess-edit',
        agent: 'claude',
        model: 'claude-sonnet-4-5',
        family: 'claude',
        attributed: true,
        recordedAt: '2026-12-07T10:10:00.000Z'
      }
    ])
  })

  it('marks session as fail-safe author on snapshot failure', async () => {
    const homeDir = makeFolder('quirky-auth-home-')
    const repoA = makeGitRepo()
    const ws = makeWorkstream(homeDir, [makeMember(MEMBER_A)])
    const harness = createHarness({
      workstream: ws,
      memberPaths: new Map([[MEMBER_A, repoA.dir]]),
      workspaces: new Map([['sess-fail', { directory: repoA.dir, kind: 'git-worktree' }]]),
      sessions: new Map([['sess-fail', { agent: 'claude', model: 'claude-sonnet-4-5' }]]),
      snapshot: async () => ({ failed: 'index.lock' })
    })

    const journal = harness.startJournal('sess-fail')
    journal.turn('t1', 'running')
    harness.observer.observe('sess-fail', journal)
    await harness.observer.idle()
    journal.turn('t1', 'completed')
    harness.observer.observe('sess-fail', journal)
    await harness.observer.idle()
    await harness.authorship.idle()

    expect(isAuthor(harness.getWorkstream(), 'sess-fail')).toBe(true)
    expect(harness.getWorkstream().authorship?.[MEMBER_A]?.[0]?.attributed).toBe(false)
  })

  it('marks session as fail-safe author on plain-folder shell writes', async () => {
    const homeDir = makeFolder('quirky-auth-home-')
    const folderDir = makeFolder('quirky-auth-folder-')
    const ws = makeWorkstream(homeDir, [makeMember(FOLDER_MEMBER)])
    const harness = createHarness({
      workstream: ws,
      memberPaths: new Map([[FOLDER_MEMBER, folderDir]]),
      workspaces: new Map([['sess-folder', { directory: folderDir, kind: 'folder' }]]),
      sessions: new Map([['sess-folder', { agent: 'codex', model: 'gpt-5' }]])
    })

    const journal = harness.startJournal('sess-folder')
    journal.turn('t1', 'running')
    harness.observer.observe('sess-folder', journal)
    await harness.observer.idle()
    journal.tool('bash-1', 't1', {
      name: 'Bash',
      input: { command: 'node build.js' },
      state: 'completed'
    })
    journal.turn('t1', 'completed')
    harness.observer.observe('sess-folder', journal)
    await harness.observer.idle()
    await harness.authorship.idle()

    expect(isAuthor(harness.getWorkstream(), 'sess-folder')).toBe(true)
    expect(harness.getWorkstream().authorship?.[FOLDER_MEMBER]?.[0]?.attributed).toBe(false)
  })

  it('marks session as fail-safe author when turn ends with no start snapshot', async () => {
    const homeDir = makeFolder('quirky-auth-home-')
    const repoA = makeGitRepo()
    const ws = makeWorkstream(homeDir, [makeMember(MEMBER_A)])
    const harness = createHarness({
      workstream: ws,
      memberPaths: new Map([[MEMBER_A, repoA.dir]]),
      workspaces: new Map([['sess-restart', { directory: repoA.dir, kind: 'git-worktree' }]]),
      sessions: new Map([['sess-restart', { agent: 'claude', model: 'claude-sonnet-4-5' }]])
    })

    const journal = new FakeJournal()
    journal.turn('t1', 'running')
    harness.observer.observe('sess-restart', journal)
    await harness.observer.idle()
    journal.turn('t1', 'completed')
    harness.observer.observe('sess-restart', journal)
    await harness.observer.idle()
    await harness.authorship.idle()

    expect(isAuthor(harness.getWorkstream(), 'sess-restart')).toBe(true)
    expect(harness.getWorkstream().authorship?.[MEMBER_A]?.[0]?.attributed).toBe(false)
  })

  it('marks session as fail-safe author when evicted past MAX_OBSERVED_SESSIONS with pending turns', async () => {
    const homeDir = makeFolder('quirky-auth-home-')
    const repoA = makeGitRepo()
    const ws = makeWorkstream(homeDir, [makeMember(MEMBER_A)])
    const workspaces = new Map<string, TurnObserverWorkspace | null>()
    const sessions = new Map<string, AuthorshipSessionInfo>()
    workspaces.set('sess-0', { directory: repoA.dir, kind: 'git-worktree' })
    sessions.set('sess-0', { agent: 'claude', model: 'claude-sonnet-4-5' })

    const harness = createHarness({
      workstream: ws,
      memberPaths: new Map([[MEMBER_A, repoA.dir]]),
      workspaces,
      sessions
    })

    const journal0 = harness.startJournal('sess-0')
    journal0.turn('t0', 'running')
    harness.observer.observe('sess-0', journal0)
    await harness.observer.idle()

    // Observe 64 more distinct sessions so sess-0 is evicted from the 64-entry map.
    for (let i = 1; i <= 64; i += 1) {
      const id = `sess-${i}`
      workspaces.set(id, null)
      harness.startJournal(id)
    }
    await harness.observer.idle()
    await harness.authorship.idle()

    expect(isAuthor(harness.getWorkstream(), 'sess-0')).toBe(true)
    expect(harness.getWorkstream().authorship?.[MEMBER_A]?.[0]?.attributed).toBe(false)
  })

  it('tracks additionalDirectories edits via editedOutside (even with no local changes) and tree-fingerprint changes', async () => {
    const homeDir = makeFolder('quirky-auth-home-')
    const repoA = makeGitRepo('quirky-auth-repo-a-')
    const repoB = makeGitRepo('quirky-auth-repo-b-')
    const ws = makeWorkstream(homeDir, [makeMember(MEMBER_A), makeMember(MEMBER_B)])
    const harness = createHarness({
      workstream: ws,
      memberPaths: new Map([
        [MEMBER_A, repoA.dir],
        [MEMBER_B, repoB.dir]
      ]),
      workspaces: new Map([
        ['sess-interactive', { directory: homeDir, kind: 'folder' }],
        ['sess-cross-git', { directory: repoA.dir, kind: 'git-worktree' }],
        ['sess-fp', { directory: repoA.dir, kind: 'git-worktree' }]
      ]),
      sessions: new Map([
        [
          'sess-interactive',
          { agent: 'claude', model: 'claude-sonnet-4-5', additionalDirectories: [repoA.dir] }
        ],
        [
          'sess-cross-git',
          { agent: 'claude', model: 'claude-sonnet-4-5', additionalDirectories: [repoB.dir] }
        ],
        ['sess-fp', { agent: 'codex', model: 'gpt-5', additionalDirectories: [repoB.dir] }]
      ])
    })

    // 1. Plain-folder interactive session edits repoA via edit tool while home has no files edited.
    const j1 = harness.startJournal('sess-interactive')
    j1.turn('t1', 'running')
    harness.observer.observe('sess-interactive', j1)
    await harness.observer.idle()
    expect(harness.authorship.turnsStartedIn(MEMBER_A)).toBe(1)
    j1.tool('edit-outside', 't1', {
      name: 'Edit',
      input: { file_path: join(repoA.dir, 'app.ts') },
      state: 'completed'
    })
    j1.turn('t1', 'completed')
    harness.observer.observe('sess-interactive', j1)
    await harness.observer.idle()
    await harness.authorship.idle()
    expect(isAuthor(harness.getWorkstream(), 'sess-interactive')).toBe(true)
    expect(harness.getWorkstream().authorship?.[MEMBER_A]?.map((r) => r.sessionId)).toEqual([
      'sess-interactive'
    ])

    // 2. Git session in repoA leaves repoA unchanged (after.tree === before.tree) but edits repoB via editedOutside.
    const j2 = harness.startJournal('sess-cross-git')
    j2.turn('t2', 'running')
    harness.observer.observe('sess-cross-git', j2)
    await harness.observer.idle()
    j2.tool('edit-b', 't2', {
      name: 'Write',
      input: { file_path: join(repoB.dir, 'new.ts') },
      state: 'completed'
    })
    j2.turn('t2', 'completed')
    harness.observer.observe('sess-cross-git', j2)
    await harness.observer.idle()
    await harness.authorship.idle()
    expect(harness.getWorkstream().authorship?.[MEMBER_B]?.map((r) => r.sessionId)).toEqual([
      'sess-cross-git'
    ])
    expect(
      harness.getWorkstream().authorship?.[MEMBER_A]?.some((r) => r.sessionId === 'sess-cross-git')
    ).toBe(false)

    // 3. Git session in repoA triggers a repoB tree fingerprint change during the turn while repoA edits one file.
    const j3 = harness.startJournal('sess-fp')
    j3.turn('t3', 'running')
    harness.observer.observe('sess-fp', j3)
    await harness.observer.idle()
    writeFileSync(join(repoA.dir, 'app.ts'), 'export const a = 99\n')
    writeFileSync(join(repoB.dir, 'app.ts'), 'export const b = 2\n')
    j3.tool('edit-a3', 't3', {
      name: 'Edit',
      input: { file_path: join(repoA.dir, 'app.ts') },
      state: 'completed'
    })
    j3.turn('t3', 'completed')
    harness.observer.observe('sess-fp', j3)
    await harness.observer.idle()
    await harness.authorship.idle()
    expect(
      harness.getWorkstream().authorship?.[MEMBER_B]?.some((r) => r.sessionId === 'sess-fp')
    ).toBe(true)
  })

  it('treats terminal workers (local or remote) and pre-tracking sessions as fail-safe authors, while excluding local native checks', async () => {
    const homeDir = makeFolder('quirky-auth-home-')
    const repoA = makeGitRepo()
    const localCheck = makeBinding({
      sessionId: 'local-check',
      role: 'check',
      surface: 'chat',
      hostId: 'local'
    })
    const remoteCheck = makeBinding({
      sessionId: 'remote-check',
      role: 'check',
      surface: 'terminal',
      hostId: 'ssh:box1',
      memberKey: MEMBER_B,
      agent: 'claude',
      model: 'claude-opus-4-6',
      family: 'claude'
    })
    const ws = makeWorkstream(homeDir, [makeMember(MEMBER_A), makeMember(MEMBER_B, 'ssh:box1')], {
      pipelineRun: makePipelineRun([localCheck, remoteCheck])
    })
    const harness = createHarness({
      workstream: ws,
      memberPaths: new Map([[MEMBER_A, repoA.dir]]),
      workspaces: new Map([
        ['sess-pre', { directory: repoA.dir, kind: 'git-worktree' }],
        ['local-check', { directory: repoA.dir, kind: 'git-worktree' }]
      ]),
      sessions: new Map([
        [
          'sess-pre',
          {
            agent: 'claude',
            model: 'claude-sonnet-4-5',
            startedAt: '2026-12-07T09:50:00.000Z'
          }
        ],
        ['local-check', { agent: 'codex', model: 'gpt-5' }]
      ])
    })

    // Terminal workers in roster (local + remote check, excluding local native check).
    await harness.authorship.reconcileTerminalWorkers(ws.id, [
      { sessionId: 'term-local', workspaceKey: MEMBER_A, agent: 'omp', model: null },
      {
        sessionId: 'remote-check',
        workspaceKey: MEMBER_B,
        agent: 'claude',
        model: 'claude-opus-4-6'
      },
      { sessionId: 'local-check', workspaceKey: MEMBER_A, agent: 'codex', model: 'gpt-5' }
    ])
    expect(isAuthor(harness.getWorkstream(), 'term-local')).toBe(true)
    expect(isAuthor(harness.getWorkstream(), 'remote-check')).toBe(true)
    expect(isAuthor(harness.getWorkstream(), 'local-check')).toBe(false)
    expect(authorFamilies(harness.getWorkstream(), [MEMBER_A, MEMBER_B])).toEqual([
      'unknown',
      'claude'
    ])

    // Pre-tracking session started before authorshipTrackedSince becomes author on turn start.
    const preJournal = harness.startJournal('sess-pre')
    preJournal.turn('t-pre', 'running')
    harness.observer.observe('sess-pre', preJournal)
    await harness.observer.idle()
    await harness.authorship.idle()
    expect(isAuthor(harness.getWorkstream(), 'sess-pre')).toBe(true)
    expect(authorFamilies(harness.getWorkstream(), [MEMBER_A])).toEqual(['unknown', 'claude'])
  })

  it('preserves authors across pipeline switches and taints a check binding that edits files', async () => {
    const homeDir = makeFolder('quirky-auth-home-')
    const repoA = makeGitRepo()
    const checkBinding = makeBinding({
      sessionId: 'sess-check',
      role: 'check',
      memberKey: MEMBER_A,
      taintedAsAuthor: false
    })
    const ws = makeWorkstream(homeDir, [makeMember(MEMBER_A)], {
      pipelineRun: makePipelineRun([checkBinding])
    })
    const harness = createHarness({
      workstream: ws,
      memberPaths: new Map([[MEMBER_A, repoA.dir]]),
      workspaces: new Map([['sess-check', { directory: repoA.dir, kind: 'git-worktree' }]]),
      sessions: new Map([['sess-check', { agent: 'codex', model: 'gpt-5' }]])
    })

    const journal = harness.startJournal('sess-check')
    journal.turn('t-chk', 'running')
    harness.observer.observe('sess-check', journal)
    await harness.observer.idle()
    writeFileSync(join(repoA.dir, 'app.ts'), 'export const a = 3\n')
    journal.tool('edit-chk', 't-chk', {
      name: 'Edit',
      input: { file_path: join(repoA.dir, 'app.ts') },
      state: 'completed'
    })
    journal.turn('t-chk', 'completed')
    harness.observer.observe('sess-check', journal)
    await harness.observer.idle()
    await harness.authorship.idle()

    const afterTaint = harness.getWorkstream()
    expect(isAuthor(afterTaint, 'sess-check')).toBe(true)
    expect(afterTaint.pipelineRun?.stages.review?.sessions[0]?.taintedAsAuthor).toBe(true)

    // Switch pipelineRun to a fresh run: authorship on Workstream persists.
    const switched: Workstream = {
      ...afterTaint,
      pipelineRun: { ...makePipelineRun([]), id: 'prun_2' }
    }
    harness.setWorkstream(switched)
    expect(isAuthor(harness.getWorkstream(), 'sess-check')).toBe(true)
    expect(authorFamilies(harness.getWorkstream(), [MEMBER_A])).toEqual(['openai'])
  })
})
