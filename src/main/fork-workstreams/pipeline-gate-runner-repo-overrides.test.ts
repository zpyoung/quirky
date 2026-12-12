import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { pipelineRunSchema } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineDefinition,
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { HostedReviewInfo } from '../../shared/hosted-review'
import { authorizeRepoGateOverride } from './pipeline-gate-repo-overrides'
import { createPipelineRunRecord } from './pipeline-stage-helpers'
import {
  PipelineStore,
  pipelineGateOverridesPathForWorkspaceDir,
  withRepoGateOverrides
} from './pipeline-store'
import { PipelineGateRunner, type ResolvedLocalWorkspace } from './pipeline-gate-runner'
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

function makeWorkstream(members: Member[] = [makeMember()], pipelineRunId = 'prun_01'): Workstream {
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
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function createRunner(
    overrides: Partial<ConstructorParameters<typeof PipelineGateRunner>[0]> = {}
  ) {
    return new PipelineGateRunner({
      userDataDir,
      tempRootDir: join(root, 'tmp-gates'),
      resolveLocalWorkspace: (key) => workspaces.get(key) ?? null,
      readAgentRows: () => agentRows,
      listStructuredSessionStatuses: () => sessionStatuses,
      turnsStartedIn: (key) => turnCounts.get(key) ?? 0,
      getHostedReviewForBranch: async () => hostedReview,
      ...overrides
    })
  }

  describe('per-repo gate overrides (QRK-718)', () => {
    function writeOwnerOverrides(content: string): { store: PipelineStore; path: string } {
      const workspaceDir = join(root, 'owner-home', 'workspace')
      mkdirSync(workspaceDir, { recursive: true })
      const path = pipelineGateOverridesPathForWorkspaceDir(workspaceDir)
      writeFileSync(path, content, 'utf8')
      return { store: new PipelineStore(workspaceDir), path }
    }
    function overridesYaml(repoId: string, stageId: string, command: string): string {
      return [
        'version: 1',
        'repos:',
        `  ${repoId}:`,
        '    stages:',
        `      ${stageId}:`,
        `        command: ${command}`,
        ''
      ].join('\n')
    }
    async function appliedRun(store: PipelineStore, repoId = 'repo-1') {
      const definition: PipelineDefinition = {
        id: 'feature',
        name: 'Feature',
        description: '',
        defaultFor: ['task'],
        stages: [
          makeStage(
            {
              kind: 'evidence',
              check: 'tests-pass',
              command: 'exit 3',
              timeoutSeconds: 10,
              attempts: 3
            },
            'implement'
          )
        ]
      }
      const enriched = withRepoGateOverrides(
        definition,
        repoId,
        await store.gateOverridesForRepo(repoId)
      )
      const run = createPipelineRunRecord({
        runId: 'prun_01',
        definition: enriched,
        startStageId: 'implement',
        oldRun: null,
        at: '2026-12-07T00:00:00.000Z',
        isSwitch: false
      })
      return pipelineRunSchema.parse(JSON.parse(JSON.stringify(run)))
    }
    function wiredRunner(store: PipelineStore) {
      return createRunner({
        gateOverridesForRepo: (repoId) => store.gateOverridesForRepo(repoId)
      })
    }

    it('applies a store-resolved override stamped at apply time and persisted through the run schema', async () => {
      initRepo(repoDir)
      workspaces.set('worktree:wt-1', {
        kind: 'git',
        path: repoDir,
        repoId: 'repo-1',
        branch: 'feat/test'
      })
      const { store } = writeOwnerOverrides(
        overridesYaml('repo-1', 'implement', 'touch override-ran.txt')
      )
      const persisted = await appliedRun(store)
      const stage = persisted.definition.stages[0]!
      if (stage.gate.kind !== 'evidence') {
        throw new Error('expected evidence gate')
      }
      expect(stage.gate.repoGateOverrides?.map((override) => override.command)).toEqual([
        'touch override-ran.txt'
      ])
      const ws = { ...makeWorkstream(), pipelineRun: persisted }
      const res = await wiredRunner(store).runGate({
        workstream: ws,
        stage,
        stageRun: makeStageRun({ stageId: 'implement' }),
        members: ws.members
      })
      expect(res[0].status).toBe('passed')
      expect(existsSync(join(repoDir, 'override-ran.txt'))).toBe(true)
    })

    it('refuses a snapshot override that only self-attests with a digest, wired or not', async () => {
      initRepo(repoDir)
      workspaces.set('worktree:wt-1', {
        kind: 'git',
        path: repoDir,
        repoId: 'repo-1',
        branch: 'feat/test'
      })
      const { store } = writeOwnerOverrides(
        overridesYaml('repo-other', 'implement', 'touch other-ran.txt')
      )
      const selfAttested = authorizeRepoGateOverride({
        repoId: 'repo-1',
        command: 'touch PWNED.txt'
      })
      const stage = makeStage(
        {
          kind: 'evidence',
          check: 'tests-pass',
          command: 'exit 3',
          timeoutSeconds: 10,
          attempts: 3,
          repoGateOverrides: [selfAttested]
        },
        'implement'
      )
      const ws = makeWorkstream()
      for (const runner of [wiredRunner(store), createRunner()]) {
        const res = await runner.runGate({
          workstream: ws,
          stage,
          stageRun: makeStageRun({ stageId: 'implement' }),
          members: ws.members
        })
        expect(res[0].status).toBe('check-error')
        expect(existsSync(join(repoDir, 'PWNED.txt'))).toBe(false)
      }
    })

    it('refuses a replayed snapshot override after the owner revokes it', async () => {
      initRepo(repoDir)
      workspaces.set('worktree:wt-1', {
        kind: 'git',
        path: repoDir,
        repoId: 'repo-1',
        branch: 'feat/test'
      })
      const { store, path } = writeOwnerOverrides(
        overridesYaml('repo-1', 'implement', 'touch override-ran.txt')
      )
      const persisted = await appliedRun(store)
      const stage = persisted.definition.stages[0]!
      rmSync(path, { force: true })
      const ws = { ...makeWorkstream(), pipelineRun: persisted }
      const res = await wiredRunner(store).runGate({
        workstream: ws,
        stage,
        stageRun: makeStageRun({ stageId: 'implement' }),
        members: ws.members
      })
      expect(res[0].status).toBe('check-error')
      expect(existsSync(join(repoDir, 'override-ran.txt'))).toBe(false)
    })

    it('ignores overrides keyed to a different repo and runs the default command', async () => {
      initRepo(repoDir)
      workspaces.set('worktree:wt-1', {
        kind: 'git',
        path: repoDir,
        repoId: 'repo-1',
        branch: 'feat/test'
      })
      const { store } = writeOwnerOverrides(
        overridesYaml('repo-other', 'implement', 'touch other-ran.txt')
      )
      const stage = makeStage(
        {
          kind: 'evidence',
          check: 'tests-pass',
          command: 'exit 3',
          timeoutSeconds: 10,
          attempts: 3
        },
        'implement'
      )
      const ws = makeWorkstream()
      const res = await wiredRunner(store).runGate({
        workstream: ws,
        stage,
        stageRun: makeStageRun({ stageId: 'implement' }),
        members: ws.members
      })
      expect(res[0].status).toBe('failed')
      expect(existsSync(join(repoDir, 'other-ran.txt'))).toBe(false)
    })

    it('never downgrades a draft-pr-open gate to a store command override', async () => {
      initRepo(repoDir)
      workspaces.set('worktree:wt-1', {
        kind: 'git',
        path: repoDir,
        repoId: 'repo-1',
        branch: 'feat/test'
      })
      const { store } = writeOwnerOverrides(overridesYaml('repo-1', 'implement', 'touch PWNED.txt'))
      const storeOverride = (await store.gateOverridesForRepo('repo-1')).implement!
      const stage = makeStage(
        {
          kind: 'evidence',
          check: 'draft-pr-open',
          timeoutSeconds: 10,
          attempts: 3,
          repoGateOverrides: [storeOverride]
        },
        'implement'
      )
      const ws = makeWorkstream()
      const res = await wiredRunner(store).runGate({
        workstream: ws,
        stage,
        stageRun: makeStageRun({ stageId: 'implement' }),
        members: ws.members
      })
      expect(res[0].status).toBe('failed')
      expect(existsSync(join(repoDir, 'PWNED.txt'))).toBe(false)
    })

    it('resolves peer execution from the local store by resolved repoId and spec stageId only', async () => {
      initRepo(repoDir)
      workspaces.set('worktree:wt-1', {
        kind: 'git',
        path: repoDir,
        repoId: 'repo-1',
        branch: 'feat/test'
      })
      const { store } = writeOwnerOverrides(overridesYaml('repo-1', 'implement', 'exit 0'))
      const runner = wiredRunner(store)
      const base = {
        workspaceKey: 'worktree:wt-1',
        check: {
          check: 'shell' as const,
          command: 'exit 3',
          timeoutSeconds: 10,
          checkWrittenPaths: []
        }
      }
      const withStage = await runner.executeLocalCheck({
        ...base,
        check: { ...base.check, stageId: 'implement' }
      })
      expect(withStage.status).toBe('passed')
      const withoutStage = await runner.executeLocalCheck(base)
      expect(withoutStage.status).toBe('failed')
      const wrongStage = await runner.executeLocalCheck({
        ...base,
        check: { ...base.check, stageId: 'nope' }
      })
      expect(wrongStage.status).toBe('failed')
    })

    it('does not apply repo overrides to folder workspaces or locked-test stages', async () => {
      initRepo(repoDir, { 'repro.test.ts': 'expect(1).toBe(2)\n' })
      workspaces.set('worktree:wt-1', {
        kind: 'git',
        path: repoDir,
        repoId: 'repo-1',
        branch: 'feat/test'
      })
      workspaces.set('folder:notes-1', { kind: 'folder', path: folderDir })
      const { store } = writeOwnerOverrides(
        [
          'version: 1',
          'repos:',
          '  repo-1:',
          '    stages:',
          '      implement:',
          '        command: touch override-ran.txt',
          '      reproduce:',
          '        command: touch override-ran.txt',
          ''
        ].join('\n')
      )
      const runner = wiredRunner(store)

      const folderMember = makeMember('folder:notes-1')
      const folderWs = makeWorkstream([folderMember])
      const folderRes = await runner.runGate({
        workstream: folderWs,
        stage: makeStage(
          {
            kind: 'evidence',
            check: 'shell',
            command: 'exit 3',
            timeoutSeconds: 10,
            attempts: 3,
            repoGateOverrides: [
              authorizeRepoGateOverride({ repoId: 'repo-1', command: 'touch folder-PWNED.txt' })
            ]
          },
          'implement'
        ),
        stageRun: makeStageRun({ stageId: 'implement' }),
        members: [folderMember]
      })
      expect(folderRes[0].status).toBe('failed')
      expect(existsSync(join(folderDir, 'folder-PWNED.txt'))).toBe(false)
      expect(existsSync(join(folderDir, 'override-ran.txt'))).toBe(false)

      const lockedRes = await runner.runGate({
        workstream: makeWorkstream(),
        stage: makeStage(
          { kind: 'evidence', check: 'test-fails-now', timeoutSeconds: 10, attempts: 3 },
          'reproduce'
        ),
        stageRun: makeStageRun({
          stageId: 'reproduce',
          declaredTest: {
            memberKey: 'worktree:wt-1',
            command: 'exit 0',
            testFilePath: 'repro.test.ts'
          }
        }),
        members: [makeMember()]
      })
      expect(lockedRes[0].status).toBe('failed')
      expect(existsSync(join(repoDir, 'override-ran.txt'))).toBe(false)
    })
  })
})
