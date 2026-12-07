import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session-journal-item-key'
import type { AgentJournalRenderItem, AgentJournalSubmission } from '../../shared/agent-session-journal-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY } from '../../shared/fork-workstreams/pipeline-capability'
import { pipelineRunGateCheckParams } from '../../shared/fork-workstreams/workstream-rpc-contract'
import type {
  GateRunIntent,
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { HostedReviewInfo } from '../../shared/hosted-review'
import { projectStructuredAgentSessionStatus } from '../../shared/structured-agent-session-projection'
import {
  MAX_LOCKED_TEST_BYTES,
  PipelineLockedTests,
  sha256Hex
} from './pipeline-locked-tests'
import {
  MemberGateLease,
  PipelineGateRunner,
  type PeerGateHostPort,
  type ResolvedLocalWorkspace
} from './pipeline-gate-runner'
import type { RollupAgentRow } from './workstream-rollup-port'

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

function initRepo(dir: string, files: Record<string, string> = { 'app.txt': 'v1\n' }): string {
  mkdirSync(dir, { recursive: true })
  runGit(dir, ['init', '-b', 'main'])
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
  runGit(dir, ['add', '.'])
  runGit(dir, ['commit', '-m', 'init'])
  return runGit(dir, ['rev-parse', 'HEAD'])
}

function makeStage(gate: PipelineStage['gate'], id = 'reproduce'): PipelineStage {
  return {
    id,
    name: id,
    skill: null,
    prompt: 'Do it',
    interactive: false,
    cast: null,
    continueSession: false,
    gate,
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: {
      softMinutes: 30,
      hardMinutes: 60,
      idleMinutes: 10,
      noProgressMinutes: 20,
      relaunches: 2
    }
  }
}

function makeStageRun(overrides: Partial<StageRunState> = {}): StageRunState {
  return {
    stageId: 'reproduce',
    status: 'open',
    round: 0,
    attempts: 0,
    relaunches: 0,
    consecutiveCheckErrors: 0,
    extraRounds: 0,
    extraAttempts: 0,
    extraRelaunches: 0,
    castOverrides: {},
    allowPromptOnly: false,
    startingCommitByMember: {},
    sessions: [],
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
    openedAt: '2026-12-07T00:00:00.000Z',
    finishedAt: null,
    ...overrides
  }
}

function makeMember(
  workspaceKey: Member['workspaceKey'] = 'worktree:wt-1',
  hostId = LOCAL_EXECUTION_HOST_ID
): Member {
  return {
    hostId,
    workspaceKey,
    ownership: 'owned',
    repoIdentity: 'repo-1',
    branch: 'feat/test',
    addedAt: '2026-12-07T00:00:00.000Z',
    addedBy: 'orchestrator'
  }
}

function makeWorkstream(
  members: Member[] = [makeMember()],
  pipelineRunId = 'prun_01'
): Workstream {
  return {
    schemaVersion: 1,
    id: 'ws_01',
    name: 'Test Workstream',
    slug: 'test-workstream',
    ownerHostId: LOCAL_EXECUTION_HOST_ID,
    home: {
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: 'folder:home-1',
      folderPath: '/tmp/home'
    },
    members,
    anchorRepoId: null,
    tracker: null,
    branchBase: 'feat/test',
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch-1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    liaison: null,
    todos: [],
    activity: [],
    settings: {
      workerCap: 4,
      defaultWorkerAgent: 'claude'
    },
    pipelineRun: {
      id: pipelineRunId,
      pipelineId: 'bug-fix',
      definition: {
        id: 'bug-fix',
        name: 'Bug fix',
        description: '',
        defaultFor: ['bug'],
        stages: []
      },
      status: 'running',
      currentStageId: 'reproduce',
      stages: {},
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-07T00:00:00.000Z',
      updatedAt: '2026-12-07T00:00:00.000Z'
    },
    authorship: {},
    authorshipTrackedSince: '2026-12-07T00:00:00.000Z',
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    archivedAt: null
  }
}

describe('PipelineGateRunner', () => {
  let root: string
  let userDataDir: string
  let repoDir: string
  let folderDir: string
  let workspaces: Map<string, ResolvedLocalWorkspace>
  let agentRows: RollupAgentRow[]
  let sessionStatuses: ('working' | 'attention' | 'idle')[]
  let turnCounts: Map<string, number>
  let hostedReview: HostedReviewInfo | null
  let peerPort: PeerGateHostPort | undefined

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'pipeline-gate-')))
    userDataDir = join(root, 'userData')
    repoDir = join(root, 'repo')
    folderDir = join(root, 'notes')
    mkdirSync(folderDir, { recursive: true })
    workspaces = new Map()
    agentRows = []
    sessionStatuses = []
    turnCounts = new Map()
    hostedReview = null
    peerPort = undefined
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function createRunner(overrides: Partial<ConstructorParameters<typeof PipelineGateRunner>[0]> = {}) {
    return new PipelineGateRunner({
      userDataDir,
      tempRootDir: join(root, 'tmp-gates'),
      resolveLocalWorkspace: (key) => workspaces.get(key) ?? null,
      readAgentRows: () => agentRows,
      listStructuredSessionStatuses: () => sessionStatuses,
      turnsStartedIn: (key) => turnCounts.get(key) ?? 0,
      getHostedReviewForBranch: async () => hostedReview,
      ...(peerPort ? { peer: peerPort } : {}),
      ...overrides
    })
  }

  it('SC-2 test-fails-now locks test contents outside record on test-failed, and rejects pass or crash', async () => {
    const testBody = 'expect(1).toBe(2)\n'
    const baseOid = initRepo(repoDir, { 'repro.test.ts': testBody })
    workspaces.set('worktree:wt-1', {
      kind: 'git',
      path: repoDir,
      repoId: 'repo-1',
      branch: 'feat/test'
    })
    const runner = createRunner()
    const ws = makeWorkstream()
    const stage = makeStage({ kind: 'evidence', check: 'test-fails-now', timeoutSeconds: 10, attempts: 3 })

    // Passes gate when test runner reports a test-level failure.
    const passResult = await runner.runGate({
      workstream: ws,
      stage,
      stageRun: makeStageRun({
        startingCommitByMember: { 'worktree:wt-1': baseOid },
        declaredTest: {
          memberKey: 'worktree:wt-1',
          command: 'printf "      Tests  1 failed (1)\\n" >&2; exit 1',
          testFilePath: 'repro.test.ts'
        }
      }),
      members: ws.members
    })
    expect(passResult).toHaveLength(1)
    expect(passResult[0].status).toBe('passed')
    expect(passResult[0].lockedContents).toBeUndefined()

    const lockedStore = new PipelineLockedTests(userDataDir)
    const verified = await lockedStore.readVerified({
      workstreamId: ws.id,
      pipelineRunId: 'prun_01',
      stageId: 'reproduce',
      expectedSha256: sha256Hex(testBody)
    })
    expect(verified).toEqual({ ok: true, utf8: testBody })

    // Fails gate when the reproduction test passes (exit 0).
    const exitedZero = await runner.runGate({
      workstream: ws,
      stage,
      stageRun: makeStageRun({
        declaredTest: {
          memberKey: 'worktree:wt-1',
          command: 'exit 0',
          testFilePath: 'repro.test.ts'
        }
      }),
      members: ws.members
    })
    expect(exitedZero[0].status).toBe('failed')

    // Returns check-error (never passes) on runner syntax/import crash or 127.
    const crashed = await runner.runGate({
      workstream: ws,
      stage,
      stageRun: makeStageRun({
        declaredTest: {
          memberKey: 'worktree:wt-1',
          command: 'printf " Test Files  1 failed (1)\\n"; exit 1',
          testFilePath: 'repro.test.ts'
        }
      }),
      members: ws.members
    })
    expect(crashed[0].status).toBe('check-error')

    const missingBin = await runner.runGate({
      workstream: ws,
      stage,
      stageRun: makeStageRun({
        declaredTest: {
          memberKey: 'worktree:wt-1',
          command: 'exit 127',
          testFilePath: 'repro.test.ts'
        }
      }),
      members: ws.members
    })
    expect(missingBin[0].status).toBe('check-error')
  })

  it('refuses locked tests larger than 256 KB with test-too-large', async () => {
    const huge = 'x'.repeat(MAX_LOCKED_TEST_BYTES + 1)
    initRepo(repoDir, { 'huge.test.ts': huge })
    workspaces.set('worktree:wt-1', {
      kind: 'git',
      path: repoDir,
      repoId: 'repo-1',
      branch: 'feat/test'
    })
    const runner = createRunner()
    const ws = makeWorkstream()
    const stage = makeStage({ kind: 'evidence', check: 'test-fails-now', timeoutSeconds: 10, attempts: 3 })

    const res = await runner.runGate({
      workstream: ws,
      stage,
      stageRun: makeStageRun({
        declaredTest: {
          memberKey: 'worktree:wt-1',
          command: 'printf "      Tests  1 failed (1)\\n"; exit 1',
          testFilePath: 'huge.test.ts'
        }
      }),
      members: ws.members
    })
    expect(res[0]).toMatchObject({ status: 'check-error', reason: 'test-too-large' })
  })

  it('fails-at-base-passes-now links only dependency dirs, overlays modified repro test, and restores it', async () => {
    const baseOid = initRepo(repoDir, {
      'src/bug.js': 'module.exports = () => false\n',
      'packages/web/keep.txt': 'ok\n',
      '.gitignore': 'node_modules/\ndist/\nbuild/\ntarget/\n.turbo/\n.next/\n.venv/\nvenv/\n'
    })
    // Create ignored dependency dirs and ignored build output dirs.
    for (const dir of [
      'node_modules/pkg',
      'packages/web/node_modules/pkg',
      '.venv/bin',
      'venv/bin',
      'dist',
      'build',
      'target',
      '.turbo',
      '.next'
    ]) {
      mkdirSync(join(repoDir, dir), { recursive: true })
      writeFileSync(join(repoDir, dir, 'marker'), 'present', 'utf8')
    }

    const lockedScript = [
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      // Verify dependency dirs were linked and build dirs were NOT linked when running in base worktree.
      'if (process.cwd() !== process.env.MEMBER_DIR) {',
      '  if (!fs.existsSync(path.join(process.cwd(), "node_modules/pkg/marker"))) process.exit(2);',
      '  if (!fs.existsSync(path.join(process.cwd(), "packages/web/node_modules/pkg/marker"))) process.exit(2);',
      '  if (!fs.existsSync(path.join(process.cwd(), ".venv/bin/marker"))) process.exit(2);',
      '  if (!fs.existsSync(path.join(process.cwd(), "venv/bin/marker"))) process.exit(2);',
      '  for (const forbidden of ["dist", "build", "target", ".turbo", ".next"]) {',
      '    if (fs.existsSync(path.join(process.cwd(), forbidden))) process.exit(3);',
      '  }',
      '}',
      'const ok = require("./src/bug.js")();',
      'if (!ok) { console.log("      Tests  1 failed (1)"); process.exit(1); }',
      'console.log("      Tests  1 passed (1)");'
    ].join('\n')

    // Fix commit changes src/bug.js to pass AND alters repro.test.js so overlay is required.
    writeFileSync(join(repoDir, 'src/bug.js'), 'module.exports = () => true\n', 'utf8')
    writeFileSync(join(repoDir, 'repro.test.js'), '// watered down test\nprocess.exit(0)\n', 'utf8')
    runGit(repoDir, ['add', 'src/bug.js', 'repro.test.js'])
    runGit(repoDir, ['commit', '-m', 'fix bug and edit repro test'])
    const fixOid = runGit(repoDir, ['rev-parse', 'HEAD'])

    const lockedStore = new PipelineLockedTests(userDataDir)
    const { sha256 } = await lockedStore.save({
      workstreamId: 'ws_01',
      pipelineRunId: 'prun_01',
      stageId: 'reproduce',
      utf8: lockedScript
    })

    workspaces.set('worktree:wt-1', {
      kind: 'git',
      path: repoDir,
      repoId: 'repo-1',
      branch: 'feat/test'
    })

    const intents: (GateRunIntent | null)[] = []
    const runner = createRunner()
    const ws = makeWorkstream()
    ws.pipelineRun!.stages.reproduce = makeStageRun({
      stageId: 'reproduce',
      lockedTest: {
        memberKey: 'worktree:wt-1',
        hostId: LOCAL_EXECUTION_HOST_ID,
        command: `MEMBER_DIR=${JSON.stringify(repoDir)} node repro.test.js`,
        testFilePath: 'repro.test.js',
        commitOid: baseOid,
        contentsSha256: sha256
      }
    })

    const fixStage = makeStage(
      { kind: 'evidence', check: 'fails-at-base-passes-now', timeoutSeconds: 10, attempts: 3 },
      'fix'
    )
    const fixRun = makeStageRun({
      stageId: 'fix',
      startingCommitByMember: { 'worktree:wt-1': baseOid },
      lockedTest: ws.pipelineRun!.stages.reproduce.lockedTest
    })

    const res = await runner.runGate({
      workstream: ws,
      stage: fixStage,
      stageRun: fixRun,
      members: ws.members,
      persistGateIntent: async (intent) => {
        intents.push(intent ? structuredClone(intent) : null)
      }
    })

    expect(res[0]).toMatchObject({
      status: 'passed',
      reproTestModifiedByFix: true
    })
    // Temp worktree path was persisted up front, overlay persisted before write, and cleared on exit.
    expect(intents[0]?.tempWorktrees).toHaveLength(1)
    expect(intents[0]?.overlay).toBeNull()
    expect(intents.some((i) => i?.overlay?.path === 'repro.test.js')).toBe(true)
    expect(intents.at(-1)).toBeNull()
    // Overlay restored back to Fix's committed test file and temp worktree removed.
    expect(readFileSync(join(repoDir, 'repro.test.js'), 'utf8')).toBe(
      '// watered down test\nprocess.exit(0)\n'
    )
    expect(existsSync(intents[0]!.tempWorktrees[0].path)).toBe(false)
    expect(runGit(repoDir, ['rev-parse', 'HEAD'])).toBe(fixOid)

    // Corrupt locked test sha -> locked-test-corrupt.
    writeFileSync(lockedStore.pathFor('ws_01', 'prun_01', 'reproduce'), 'tampered', 'utf8')
    const corruptRes = await runner.runGate({
      workstream: ws,
      stage: fixStage,
      stageRun: fixRun,
      members: ws.members
    })
    expect(corruptRes[0]).toMatchObject({ status: 'check-error', reason: 'locked-test-corrupt' })
  })

  it('reads declaredTest at HEAD when Reproduce was skipped in fails-at-base-passes-now', async () => {
    const baseOid = initRepo(repoDir, { 'src/bug.js': 'module.exports = () => false\n' })
    const reproCode =
      'if (!require("./src/bug.js")()) { console.log("      Tests  1 failed (1)"); process.exit(1); }\n'
    writeFileSync(join(repoDir, 'src/bug.js'), 'module.exports = () => true\n', 'utf8')
    writeFileSync(join(repoDir, 'repro.test.js'), reproCode, 'utf8')
    runGit(repoDir, ['add', '.'])
    runGit(repoDir, ['commit', '-m', 'fix'])

    workspaces.set('worktree:wt-1', {
      kind: 'git',
      path: repoDir,
      repoId: 'repo-1',
      branch: 'feat/test'
    })
    const runner = createRunner()
    const ws = makeWorkstream()
    const fixStage = makeStage(
      { kind: 'evidence', check: 'fails-at-base-passes-now', timeoutSeconds: 10, attempts: 3 },
      'fix'
    )
    const res = await runner.runGate({
      workstream: ws,
      stage: fixStage,
      stageRun: makeStageRun({
        stageId: 'fix',
        startingCommitByMember: { 'worktree:wt-1': baseOid },
        declaredTest: {
          memberKey: 'worktree:wt-1',
          command: 'node repro.test.js',
          testFilePath: 'repro.test.js'
        },
        lockedTest: null
      }),
      members: ws.members
    })
    expect(res[0]).toMatchObject({ status: 'passed' })
    expect(res[0].reproTestModifiedByFix).toBeUndefined()
  })

  it('refuses held lease, busy agent row (needs-you), and busy structured session', async () => {
    initRepo(repoDir)
    workspaces.set('worktree:wt-1', {
      kind: 'git',
      path: repoDir,
      repoId: 'repo-1',
      branch: 'feat/test'
    })
    const lease = new MemberGateLease()
    const runner = createRunner({ lease })
    const ws = makeWorkstream()
    const stage = makeStage({ kind: 'evidence', check: 'shell', command: 'exit 0', timeoutSeconds: 10, attempts: 3 })

    // 1. Held lease.
    const release = lease.tryAcquire('worktree:wt-1')!
    expect(release).not.toBeNull()
    const leasedRes = await runner.runGate({ workstream: ws, stage, stageRun: makeStageRun(), members: ws.members })
    expect(leasedRes[0].status).toBe('member-busy')
    release()

    // 2. Agent row with phase 'needs-you' (using bare worktreeId like readAgentRows produces).
    agentRows = [{ paneKey: 'term-1', workspaceId: 'wt-1', phase: 'needs-you' }]
    const needsYouRes = await runner.runGate({ workstream: ws, stage, stageRun: makeStageRun(), members: ws.members })
    expect(needsYouRes[0].status).toBe('member-busy')
    agentRows = []

    // 3. Structured session projecting 'attention' via projectStructuredAgentSessionStatus (even with no agentRows).
    const pendingQuestionItems: AgentJournalRenderItem[] = [
      {
        itemId: agentJournalItemKey({ provider: 'quirky', clientMessageId: 'q-1' }),
        sequence: 1,
        revision: 1,
        observedAt: 1,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'question',
          question: 'Q?',
          options: [],
          questions: [{ id: 'q1', header: 'H', question: 'Q?', options: [], multiSelect: false }],
          resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
        }
      }
    ]
    const submissions: AgentJournalSubmission[] = []
    expect(projectStructuredAgentSessionStatus(pendingQuestionItems, submissions, 1)).toBe('attention')
    sessionStatuses = [projectStructuredAgentSessionStatus(pendingQuestionItems, submissions, 1)]
    const structuredRes = await runner.runGate({ workstream: ws, stage, stageRun: makeStageRun(), members: ws.members })
    expect(structuredRes[0].status).toBe('member-busy')
  })

  it('enforces commit-first while ignoring matching checkWrittenPaths and saves restore patches', async () => {
    initRepo(repoDir, { 'tracked.txt': 'original\n' })
    workspaces.set('worktree:wt-1', {
      kind: 'git',
      path: repoDir,
      repoId: 'repo-1',
      branch: 'feat/test'
    })
    const runner = createRunner()
    const ws = makeWorkstream()

    // Tracked edit -> commit-first.
    writeFileSync(join(repoDir, 'tracked.txt'), 'dirty\n', 'utf8')
    const dirtyRes = await runner.runGate({
      workstream: ws,
      stage: makeStage({ kind: 'evidence', check: 'shell', command: 'exit 0', timeoutSeconds: 10, attempts: 3 }),
      stageRun: makeStageRun(),
      members: ws.members
    })
    expect(dirtyRes[0].status).toBe('commit-first')
    runGit(repoDir, ['checkout', '--', 'tracked.txt'])

    // Check modifies tracked.txt and writes untracked artifact.txt -> restore patch saved, tracked.txt restored, artifact.txt recorded.
    const firstPass = await runner.runGate({
      workstream: ws,
      stage: makeStage({
        kind: 'evidence',
        check: 'shell',
        command: 'echo "by check" > tracked.txt && echo "cache-v1" > artifact.txt',
        timeoutSeconds: 10,
        attempts: 3
      }),
      stageRun: makeStageRun(),
      members: ws.members
    })
    expect(firstPass[0].status).toBe('passed')
    expect(readFileSync(join(repoDir, 'tracked.txt'), 'utf8')).toBe('original\n')
    expect(firstPass[0].newCheckWrittenPaths).toEqual([
      { path: 'artifact.txt', sha256: sha256Hex('cache-v1\n') }
    ])
    const restoreDir = join(userDataDir, 'workstream-pipelines', ws.id, 'gate-restores')
    const patches = readdirSync(restoreDir)
    expect(patches.some((file) => file.endsWith('.patch') && readFileSync(join(restoreDir, file), 'utf8').includes('by check'))).toBe(true)

    // Subsequent gate run ignores artifact.txt whose sha still matches.
    const secondPass = await runner.runGate({
      workstream: ws,
      stage: makeStage({ kind: 'evidence', check: 'shell', command: 'exit 0', timeoutSeconds: 10, attempts: 3 }),
      stageRun: makeStageRun({
        checkWrittenPaths: { 'worktree:wt-1': firstPass[0].newCheckWrittenPaths! }
      }),
      members: ws.members
    })
    expect(secondPass[0].status).toBe('passed')

    // If artifact.txt sha changed externally, commit-first catches it.
    writeFileSync(join(repoDir, 'artifact.txt'), 'user-edited\n', 'utf8')
    const changedUntracked = await runner.runGate({
      workstream: ws,
      stage: makeStage({ kind: 'evidence', check: 'shell', command: 'exit 0', timeoutSeconds: 10, attempts: 3 }),
      stageRun: makeStageRun({
        checkWrittenPaths: { 'worktree:wt-1': firstPass[0].newCheckWrittenPaths! }
      }),
      members: ws.members
    })
    expect(changedUntracked[0].status).toBe('commit-first')
  })

  it('returns member-changed with NOTHING restored when HEAD moves, a turn starts, or an agent becomes busy mid-run', async () => {
    initRepo(repoDir, { 'tracked.txt': 'original\n' })
    workspaces.set('worktree:wt-1', {
      kind: 'git',
      path: repoDir,
      repoId: 'repo-1',
      branch: 'feat/test'
    })
    const ws = makeWorkstream()

    // 1. HEAD moves mid-run (plus leaves tracked.txt modified) -> nothing restored.
    const runnerHeadMove = createRunner()
    const headMoveRes = await runnerHeadMove.runGate({
      workstream: ws,
      stage: makeStage({
        kind: 'evidence',
        check: 'shell',
        command: 'git commit --allow-empty -m "moved" && echo "unrestored" > tracked.txt',
        timeoutSeconds: 10,
        attempts: 3
      }),
      stageRun: makeStageRun(),
      members: ws.members
    })
    expect(headMoveRes[0]).toMatchObject({ status: 'check-error', reason: 'member-changed' })
    expect(readFileSync(join(repoDir, 'tracked.txt'), 'utf8')).toBe('unrestored\n')
    expect(existsSync(join(userDataDir, 'workstream-pipelines', ws.id, 'gate-restores'))).toBe(false)
    runGit(repoDir, ['checkout', '--', 'tracked.txt'])

    // 2. Turn starts between snapshot (step 3) and idle test (step 4).
    let rowReads = 0
    const runnerTurnBetween = createRunner({
      readAgentRows: () => {
        rowReads += 1
        if (rowReads === 1) {
          turnCounts.set('worktree:wt-1', 1)
        }
        return []
      }
    })
    const turnBetweenRes = await runnerTurnBetween.runGate({
      workstream: ws,
      stage: makeStage({
        kind: 'evidence',
        check: 'shell',
        command: 'echo "keep-me" > tracked.txt',
        timeoutSeconds: 10,
        attempts: 3
      }),
      stageRun: makeStageRun(),
      members: ws.members
    })
    expect(turnBetweenRes[0]).toMatchObject({ status: 'check-error', reason: 'member-changed' })
    expect(readFileSync(join(repoDir, 'tracked.txt'), 'utf8')).toBe('keep-me\n')
    runGit(repoDir, ['checkout', '--', 'tracked.txt'])

    // 3. Terminal agent row becomes busy mid-run -> member-changed, nothing restored.
    let readCall = 0
    const runnerBusyMidRun = createRunner({
      readAgentRows: () => {
        readCall += 1
        return readCall >= 2 ? [{ paneKey: 'term-1', workspaceId: 'wt-1', phase: 'working' }] : []
      }
    })
    const busyMidRes = await runnerBusyMidRun.runGate({
      workstream: ws,
      stage: makeStage({
        kind: 'evidence',
        check: 'shell',
        command: 'echo "mid-run-edit" > tracked.txt',
        timeoutSeconds: 10,
        attempts: 3
      }),
      stageRun: makeStageRun(),
      members: ws.members
    })
    expect(busyMidRes[0]).toMatchObject({ status: 'check-error', reason: 'member-changed' })
    expect(readFileSync(join(repoDir, 'tracked.txt'), 'utf8')).toBe('mid-run-edit\n')
  })

  it('handles folder workspaces (SC-11) and GitHub/GitLab draft-pr-open checks', async () => {
    initRepo(repoDir)
    workspaces.set('worktree:wt-1', {
      kind: 'git',
      path: repoDir,
      repoId: 'repo-1',
      branch: 'feat/test'
    })
    workspaces.set('folder:notes-1', { kind: 'folder', path: folderDir })
    const runner = createRunner()

    const folderMember = makeMember('folder:notes-1')
    const folderWs = makeWorkstream([folderMember])

    // Folder runs shell in place (skips clean check) and degrades draft-pr-open / fails-at-base-passes-now.
    const folderShell = await runner.runGate({
      workstream: folderWs,
      stage: makeStage({ kind: 'evidence', check: 'shell', command: 'test -d .', timeoutSeconds: 10, attempts: 3 }),
      stageRun: makeStageRun(),
      members: [folderMember]
    })
    expect(folderShell[0].status).toBe('passed')

    const folderDraft = await runner.runGate({
      workstream: folderWs,
      stage: makeStage({ kind: 'evidence', check: 'draft-pr-open', timeoutSeconds: 10, attempts: 3 }),
      stageRun: makeStageRun(),
      members: [folderMember]
    })
    expect(folderDraft[0]).toMatchObject({ status: 'not-applicable', reason: 'folder-workspace' })

    const folderFailsAtBase = await runner.runGate({
      workstream: folderWs,
      stage: makeStage({ kind: 'evidence', check: 'fails-at-base-passes-now', timeoutSeconds: 10, attempts: 3 }),
      stageRun: makeStageRun(),
      members: [folderMember]
    })
    expect(folderFailsAtBase[0]).toMatchObject({
      status: 'not-applicable',
      reason: 'folder-workspace'
    })

    // GitHub draft PR and GitLab draft MR pass; open non-draft fails.
    const gitWs = makeWorkstream([makeMember()])
    const draftStage = makeStage({ kind: 'evidence', check: 'draft-pr-open', timeoutSeconds: 10, attempts: 3 })

    hostedReview = {
      provider: 'github',
      number: 42,
      title: 'Draft PR',
      state: 'draft',
      url: 'https://github.com/org/repo/pull/42',
      status: 'pending',
      updatedAt: '2026-12-07T00:00:00.000Z',
      mergeable: 'MERGEABLE'
    }
    expect((await runner.runGate({ workstream: gitWs, stage: draftStage, stageRun: makeStageRun(), members: gitWs.members }))[0].status).toBe('passed')

    const gitlabDraft: HostedReviewInfo = {
      provider: 'gitlab',
      number: 99,
      title: 'Draft MR',
      state: 'draft',
      url: 'https://gitlab.example.com/org/repo/-/merge_requests/99',
      status: 'pending',
      updatedAt: '2026-12-07T00:00:00.000Z',
      mergeable: 'MERGEABLE'
    }
    hostedReview = gitlabDraft
    expect((await runner.runGate({ workstream: gitWs, stage: draftStage, stageRun: makeStageRun(), members: gitWs.members }))[0].status).toBe('passed')

    hostedReview = { ...gitlabDraft, state: 'open' }
    expect((await runner.runGate({ workstream: gitWs, stage: draftStage, stageRun: makeStageRun(), members: gitWs.members }))[0].status).toBe('failed')
  })

  it('dispatches peer checks with capability negotiation, timeout calculation, checkWrittenPaths round-trip, and startup cleanup', async () => {
    const baseOid = initRepo(repoDir, { 'repro.test.js': 'console.log("      Tests  1 failed (1)"); process.exit(1)\n' })
    workspaces.set('worktree:remote-wt', {
      kind: 'git',
      path: repoDir,
      repoId: 'repo-1',
      branch: 'feat/remote'
    })
    const remoteRunner = createRunner()

    const callPeerSpy = vi.fn(async (_envId: string, method: string, params: unknown) => {
      if (method === 'pipeline.runGateCheck') {
        return remoteRunner.executeLocalCheck(pipelineRunGateCheckParams.parse(params))
      }
      throw new Error(`Unexpected method: ${method}`)
    })

    // 1. Capable peer runs test-fails-now and returns lockedContents, owning host saves it & strips from result.
    let capabilities: string[] = [WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY]
    const owningRunner = createRunner({
      peer: {
        hasCapability: async (_env, cap) => capabilities.includes(cap),
        callPeer: callPeerSpy
      }
    })
    const remoteMember = makeMember('worktree:remote-wt', 'runtime:env-1')
    const remoteWs = makeWorkstream([remoteMember])

    const reproRes = await owningRunner.runGate({
      workstream: remoteWs,
      stage: makeStage({ kind: 'evidence', check: 'test-fails-now', timeoutSeconds: 45, attempts: 3 }),
      stageRun: makeStageRun({
        declaredTest: {
          memberKey: 'worktree:remote-wt',
          command: 'node repro.test.js',
          testFilePath: 'repro.test.js'
        }
      }),
      members: [remoteMember]
    })
    expect(reproRes[0].status).toBe('passed')
    expect(reproRes[0].lockedContents).toBeUndefined()
    expect(callPeerSpy).toHaveBeenCalledWith(
      'env-1',
      'pipeline.runGateCheck',
      expect.objectContaining({ workspaceKey: 'worktree:remote-wt' }),
      2 * 45 * 1000 + 60_000
    )

    // 2. Peer reproduces checkWrittenPaths round-trip.
    const writeRes = await owningRunner.runGate({
      workstream: remoteWs,
      stage: makeStage({
        kind: 'evidence',
        check: 'shell',
        command: 'echo "peer-tmp" > peer-out.txt',
        timeoutSeconds: 10,
        attempts: 3
      }),
      stageRun: makeStageRun(),
      members: [remoteMember]
    })
    expect(writeRes[0].newCheckWrittenPaths).toEqual([
      { path: 'peer-out.txt', sha256: sha256Hex('peer-tmp\n') }
    ])
    const reuseRes = await owningRunner.runGate({
      workstream: remoteWs,
      stage: makeStage({ kind: 'evidence', check: 'shell', command: 'exit 0', timeoutSeconds: 10, attempts: 3 }),
      stageRun: makeStageRun({
        checkWrittenPaths: { 'worktree:remote-wt': writeRes[0].newCheckWrittenPaths! }
      }),
      members: [remoteMember]
    })
    expect(reuseRes[0].status).toBe('passed')
    rmSync(join(repoDir, 'peer-out.txt'))

    // 3. Peer fails-at-base-passes-now when Reproduce skipped omits locked and peer reads HEAD.
    writeFileSync(join(repoDir, 'repro.test.js'), 'console.log("      Tests  1 passed (1)"); process.exit(0)\n', 'utf8')
    runGit(repoDir, ['add', 'repro.test.js'])
    runGit(repoDir, ['commit', '-m', 'update test to pass'])
    // Since Reproduce was skipped and test at HEAD passes on latest AND fails if base... wait: if test at HEAD passes unconditionally it would pass at base too; make it check a committed flag file.
    writeFileSync(join(repoDir, 'fixed.flag'), 'yes\n', 'utf8')
    writeFileSync(
      join(repoDir, 'repro.test.js'),
      'if (!require("node:fs").existsSync("fixed.flag")) { console.log("      Tests  1 failed (1)"); process.exit(1); }\n',
      'utf8'
    )
    runGit(repoDir, ['add', 'fixed.flag', 'repro.test.js'])
    runGit(repoDir, ['commit', '-m', 'fix with flag'])

    const skippedReproPeer = await owningRunner.runGate({
      workstream: remoteWs,
      stage: makeStage(
        { kind: 'evidence', check: 'fails-at-base-passes-now', timeoutSeconds: 10, attempts: 3 },
        'fix'
      ),
      stageRun: makeStageRun({
        stageId: 'fix',
        startingCommitByMember: { 'worktree:remote-wt': baseOid },
        declaredTest: {
          memberKey: 'worktree:remote-wt',
          command: 'node repro.test.js',
          testFilePath: 'repro.test.js'
        },
        lockedTest: null
      }),
      members: [remoteMember]
    })
    expect(skippedReproPeer[0].status).toBe('passed')

    // 4. Older peer lacking capability -> not-applicable (remote-host-unsupported).
    capabilities = []
    const unsupportedRes = await owningRunner.runGate({
      workstream: remoteWs,
      stage: makeStage({ kind: 'evidence', check: 'shell', command: 'exit 0', timeoutSeconds: 10, attempts: 3 }),
      stageRun: makeStageRun(),
      members: [remoteMember]
    })
    expect(unsupportedRes[0]).toMatchObject({
      status: 'not-applicable',
      reason: 'remote-host-unsupported'
    })

    // 5. Peer timeout/disconnect -> check-error (peer-unreachable).
    const unreachableRunner = createRunner({
      peer: {
        hasCapability: async () => true,
        callPeer: async () => {
          throw new Error('Request timed out')
        }
      }
    })
    const unreachableRes = await unreachableRunner.runGate({
      workstream: remoteWs,
      stage: makeStage({ kind: 'evidence', check: 'shell', command: 'exit 0', timeoutSeconds: 10, attempts: 3 }),
      stageRun: makeStageRun(),
      members: [remoteMember]
    })
    expect(unreachableRes[0]).toMatchObject({
      status: 'check-error',
      reason: 'peer-unreachable'
    })

    // 6. readLocalMemberState returns head, treeFingerprint, diffLines and rejects unknown workspace.
    const state = await remoteRunner.readLocalMemberState({
      workspaceKey: 'worktree:remote-wt',
      base: baseOid
    })
    expect(state.head).toBe(runGit(repoDir, ['rev-parse', 'HEAD']))
    expect(state.treeFingerprint.startsWith(`${state.head}:`)).toBe(true)
    expect(state.diffLines).toBeGreaterThan(0)
    await expect(
      remoteRunner.readLocalMemberState({ workspaceKey: 'worktree:missing' })
    ).rejects.toMatchObject({ reason: 'workspace_not_found' })

    // 7. Peer startup cleanup from peer-gate-runs/*.json restores overlay & removes stray temp worktrees.
    const strayWorktree = join(root, 'tmp-gates', 'peer', 'stray-wt')
    runGit(repoDir, ['worktree', 'add', '--detach', strayWorktree, baseOid])
    writeFileSync(join(repoDir, 'repro.test.js'), 'overlaid-dirty\n', 'utf8')
    const peerRunsDir = join(userDataDir, 'workstream-pipelines', 'peer-gate-runs')
    mkdirSync(peerRunsDir, { recursive: true })
    const intentFile = join(peerRunsDir, `${sha256Hex('worktree:remote-wt')}.json`)
    writeFileSync(
      intentFile,
      JSON.stringify({
        workspaceKey: 'worktree:remote-wt',
        memberPath: repoDir,
        startedAt: '2026-12-07T00:00:00.000Z',
        tempWorktrees: [{ memberKey: 'worktree:remote-wt', path: strayWorktree }],
        overlay: { memberKey: 'worktree:remote-wt', path: 'repro.test.js' }
      }),
      'utf8'
    )

    await remoteRunner.reconcilePeerGateRuns()
    expect(existsSync(intentFile)).toBe(false)
    expect(existsSync(strayWorktree)).toBe(false)
    expect(readFileSync(join(repoDir, 'repro.test.js'), 'utf8')).not.toBe('overlaid-dirty\n')
    expect(lstatSync(repoDir).isDirectory()).toBe(true)
  })

  it('refuses symlink testFilePath targets and parent dirs without touching external files', async () => {
    const outsideDir = join(root, 'outside')
    mkdirSync(outsideDir, { recursive: true })
    const outsideFile = join(outsideDir, 'secret.txt')
    const outsideNested = join(outsideDir, 'nested.test.js')
    const outsideBaseOnly = join(outsideDir, 'base-only.test.js')
    writeFileSync(outsideFile, 'do-not-overwrite\n', 'utf8')
    writeFileSync(outsideNested, 'nested-untouched\n', 'utf8')
    writeFileSync(outsideBaseOnly, 'base-untouched\n', 'utf8')

    initRepo(repoDir, { 'app.txt': 'v1\n' })
    symlinkSync(outsideFile, join(repoDir, 'linked.test.js'))
    symlinkSync(outsideDir, join(repoDir, 'linked-dir'))
    symlinkSync(outsideDir, join(repoDir, 'base-only-dir'))
    runGit(repoDir, ['add', 'linked.test.js', 'linked-dir', 'base-only-dir'])
    runGit(repoDir, ['commit', '-m', 'add symlinks'])
    const baseOid = runGit(repoDir, ['rev-parse', 'HEAD'])

    // Replace base-only-dir symlink at fix commit so only startingCommit contains the symlink.
    runGit(repoDir, ['rm', 'base-only-dir'])
    mkdirSync(join(repoDir, 'base-only-dir'), { recursive: true })
    writeFileSync(join(repoDir, 'base-only-dir', 'base-only.test.js'), 'process.exit(0)\n', 'utf8')
    runGit(repoDir, ['add', 'base-only-dir/base-only.test.js'])
    runGit(repoDir, ['commit', '-m', 'replace base-only-dir'])

    workspaces.set('worktree:wt-1', { kind: 'git', path: repoDir, repoId: 'repo-1', branch: 'feat/test' })
    const { sha256 } = await new PipelineLockedTests(userDataDir).save({
      workstreamId: 'ws_01',
      pipelineRunId: 'prun_01',
      stageId: 'reproduce',
      utf8: 'console.log("OVERWRITTEN"); process.exit(1)\n'
    })
    const runner = createRunner()
    const ws = makeWorkstream()
    const reproStage = makeStage({ kind: 'evidence', check: 'test-fails-now', timeoutSeconds: 10, attempts: 3 })
    const fixStage = makeStage({ kind: 'evidence', check: 'fails-at-base-passes-now', timeoutSeconds: 10, attempts: 3 }, 'fix')

    const reproRes = await runner.runGate({
      workstream: ws,
      stage: reproStage,
      stageRun: makeStageRun({ declaredTest: { memberKey: 'worktree:wt-1', command: 'printf "      Tests  1 failed (1)\\n"; exit 1', testFilePath: 'linked.test.js' } }),
      members: ws.members
    })
    expect(reproRes[0].status).toBe('check-error')
    expect(readFileSync(outsideFile, 'utf8')).toBe('do-not-overwrite\n')

    for (const [testFilePath, target, expected] of [
      ['linked-dir/nested.test.js', outsideNested, 'nested-untouched\n'],
      ['base-only-dir/base-only.test.js', outsideBaseOnly, 'base-untouched\n']
    ] as const) {
      const res = await runner.runGate({
        workstream: ws,
        stage: fixStage,
        stageRun: makeStageRun({
          stageId: 'fix',
          startingCommitByMember: { 'worktree:wt-1': baseOid },
          lockedTest: { memberKey: 'worktree:wt-1', hostId: LOCAL_EXECUTION_HOST_ID, command: `node ${testFilePath}`, testFilePath, commitOid: baseOid, contentsSha256: sha256 }
        }),
        members: ws.members
      })
      expect(res[0].status).toBe('check-error')
      expect(readFileSync(target, 'utf8')).toBe(expected)
    }
  })

  it('aborts restore and leaves tracked edits intact when saving the recovery patch fails', async () => {
    initRepo(repoDir, { 'tracked.txt': 'original\n' })
    workspaces.set('worktree:wt-1', { kind: 'git', path: repoDir, repoId: 'repo-1', branch: 'feat/test' })
    const runner = createRunner()
    const ws = makeWorkstream()
    const stage = makeStage({ kind: 'evidence', check: 'shell', command: 'echo "kept-on-failure" > tracked.txt', timeoutSeconds: 10, attempts: 3 })

    runGit(repoDir, ['config', 'diff.external', '/usr/bin/false'])
    const diffFailRes = await runner.runGate({ workstream: ws, stage, stageRun: makeStageRun(), members: ws.members })
    expect(diffFailRes[0].status).toBe('check-error')
    expect(readFileSync(join(repoDir, 'tracked.txt'), 'utf8')).toBe('kept-on-failure\n')

    runGit(repoDir, ['config', '--unset', 'diff.external'])
    runGit(repoDir, ['checkout', '--', 'tracked.txt'])
    const wsRestoreParent = join(userDataDir, 'workstream-pipelines', ws.id)
    mkdirSync(wsRestoreParent, { recursive: true })
    writeFileSync(join(wsRestoreParent, 'gate-restores'), 'blocking-file', 'utf8')

    const writeFailRes = await runner.runGate({ workstream: ws, stage, stageRun: makeStageRun(), members: ws.members })
    expect(writeFailRes[0].status).toBe('check-error')
    expect(readFileSync(join(repoDir, 'tracked.txt'), 'utf8')).toBe('kept-on-failure\n')
  })

  it('preserves peer gate intent file when overlay restore fails during reconcilePeerGateRuns', async () => {
    initRepo(repoDir, { 'repro.test.js': 'committed\n' })
    writeFileSync(join(repoDir, 'repro.test.js'), 'overlaid-dirty\n', 'utf8')
    const indexLockPath = join(repoDir, '.git', 'index.lock')
    writeFileSync(indexLockPath, '', 'utf8')

    const peerRunsDir = join(userDataDir, 'workstream-pipelines', 'peer-gate-runs')
    mkdirSync(peerRunsDir, { recursive: true })
    const intentFile = join(peerRunsDir, `${sha256Hex('worktree:remote-wt')}.json`)
    writeFileSync(intentFile, JSON.stringify({
      workspaceKey: 'worktree:remote-wt',
      memberPath: repoDir,
      startedAt: '2026-12-07T00:00:00.000Z',
      tempWorktrees: [],
      overlay: { memberKey: 'worktree:remote-wt', path: 'repro.test.js' }
    }), 'utf8')

    const remoteRunner = createRunner()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await remoteRunner.reconcilePeerGateRuns()
      expect(warnSpy).toHaveBeenCalled()
      expect(existsSync(intentFile)).toBe(true)
      expect(readFileSync(join(repoDir, 'repro.test.js'), 'utf8')).toBe('overlaid-dirty\n')

      rmSync(indexLockPath)
      await remoteRunner.reconcilePeerGateRuns()
      expect(existsSync(intentFile)).toBe(false)
      expect(readFileSync(join(repoDir, 'repro.test.js'), 'utf8')).toBe('committed\n')
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('preserves peer gate intent file when workspace is temporarily unavailable during reconcilePeerGateRuns', async () => {
    initRepo(repoDir, { 'repro.test.js': 'committed\n' })
    writeFileSync(join(repoDir, 'repro.test.js'), 'overlaid-dirty\n', 'utf8')

    const offlinePath = join(root, 'repo-offline')
    renameSync(repoDir, offlinePath)

    const peerRunsDir = join(userDataDir, 'workstream-pipelines', 'peer-gate-runs')
    mkdirSync(peerRunsDir, { recursive: true })
    const intentFile = join(peerRunsDir, `${sha256Hex('worktree:remote-wt')}.json`)
    writeFileSync(intentFile, JSON.stringify({
      workspaceKey: 'worktree:remote-wt',
      memberPath: repoDir,
      startedAt: '2026-12-07T00:00:00.000Z',
      tempWorktrees: [],
      overlay: { memberKey: 'worktree:remote-wt', path: 'repro.test.js' }
    }), 'utf8')

    const remoteRunner = createRunner()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await remoteRunner.reconcilePeerGateRuns()
      expect(warnSpy).toHaveBeenCalled()
      expect(existsSync(intentFile)).toBe(true)

      renameSync(offlinePath, repoDir)
      await remoteRunner.reconcilePeerGateRuns()
      expect(existsSync(intentFile)).toBe(false)
      expect(readFileSync(join(repoDir, 'repro.test.js'), 'utf8')).toBe('committed\n')
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('refuses symlink swap during persistOverlay before writing overlaid reproduction test', async () => {
    const outsideDir = join(root, 'outside-swap')
    mkdirSync(outsideDir, { recursive: true })
    const outsideFile = join(outsideDir, 'secret.txt')
    writeFileSync(outsideFile, 'untouched\n', 'utf8')

    const baseOid = initRepo(repoDir, {
      'app.txt': 'v1\n',
      'repro.test.js': 'if (require("node:fs").readFileSync("app.txt","utf8").trim() !== "v2") { console.log("      Tests  1 failed (1)"); process.exit(1); }\n'
    })
    writeFileSync(join(repoDir, 'app.txt'), 'v2\n', 'utf8')
    writeFileSync(join(repoDir, 'repro.test.js'), 'process.exit(0)\n', 'utf8')
    runGit(repoDir, ['add', 'app.txt', 'repro.test.js'])
    runGit(repoDir, ['commit', '-m', 'fix and modify test'])

    workspaces.set('worktree:wt-1', { kind: 'git', path: repoDir, repoId: 'repo-1', branch: 'feat/test' })
    const lockedUtf8 = 'if (require("node:fs").readFileSync("app.txt","utf8").trim() !== "v2") { console.log("      Tests  1 failed (1)"); process.exit(1); }\n'
    const { sha256 } = await new PipelineLockedTests(userDataDir).save({
      workstreamId: 'ws_01',
      pipelineRunId: 'prun_01',
      stageId: 'reproduce',
      utf8: lockedUtf8
    })
    const runner = createRunner()
    const ws = makeWorkstream()
    const lockedTest = {
      memberKey: 'worktree:wt-1' as const,
      hostId: LOCAL_EXECUTION_HOST_ID,
      command: 'node repro.test.js',
      testFilePath: 'repro.test.js',
      commitOid: baseOid,
      contentsSha256: sha256
    }
    ws.pipelineRun!.stages.reproduce = makeStageRun({
      stageId: 'reproduce',
      lockedTest
    })
    const fixStage = makeStage({ kind: 'evidence', check: 'fails-at-base-passes-now', timeoutSeconds: 10, attempts: 3 }, 'fix')

    let swapped = false
    const res = await runner.runGate({
      workstream: ws,
      stage: fixStage,
      stageRun: makeStageRun({
        stageId: 'fix',
        startingCommitByMember: { 'worktree:wt-1': baseOid },
        lockedTest
      }),
      members: ws.members,
      persistGateIntent: async (intent: GateRunIntent | null) => {
        if (intent?.overlay && !swapped) {
          swapped = true
          rmSync(join(repoDir, 'repro.test.js'))
          symlinkSync(outsideFile, join(repoDir, 'repro.test.js'))
        }
      }
    })

    expect(swapped).toBe(true)
    expect(res[0].status).toBe('check-error')
    expect(readFileSync(outsideFile, 'utf8')).toBe('untouched\n')
  })
})
