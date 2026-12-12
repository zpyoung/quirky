import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import { getDefaultRepoHookSettings } from '../../shared/constants'
import { prepareRuntimeLocalWorktreeSetup } from '../runtime/runtime-local-worktree-setup'
import type { ExecuteContext } from '../../shared/fork-heimdall/kind-contract'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import {
  ObjectiveEnrolledWorkspaceDirtyError,
  prepareObjectiveDispatchWorkspace
} from './dispatch-worktree'
import type { ObjectiveSnapshotBinding } from './execution-context'
import type { ObjectiveStore } from './objective-store'

const { runGit, classifyDirtyPaths } = vi.hoisted(() => ({
  runGit: vi.fn(),
  classifyDirtyPaths: vi.fn()
}))

const { loadHooks, runResolvedHook } = vi.hoisted(() => ({
  loadHooks: vi.fn(),
  runResolvedHook: vi.fn()
}))

vi.mock('../hooks', () => ({ loadHooks, runResolvedHook }))
vi.mock('./content-identity', () => ({
  objectiveGitCommandForTarget: () => runGit
}))
vi.mock('./landing-territory', () => ({
  objectiveDirtyPathsByTerritory: classifyDirtyPaths
}))
vi.mock('./merge-train-git', () => ({
  OBJECTIVE_MERGE_TRAIN_MAX_PATHS: 256
}))

it('pauses before creating a child when serial output is still dirty in the enrolled worktree', async () => {
  runGit.mockResolvedValue({ stdout: 'dirty', stderr: '' })
  classifyDirtyPaths.mockReturnValue({ inside: ['src/serial-output.ts'], outside: [] })
  const createManagedWorktree = vi.fn()
  const setParallelNote = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of ObjectiveStore, a class with private fields no object literal can structurally satisfy; only the methods below are exercised.
  const objectiveStore = {
    getDispatch: () => null,
    setParallelNote,
    clearParallelNoteWithPrefix: vi.fn()
  } as unknown as ObjectiveStore
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of the large WatcherEnrollment/ObjectiveEnrollmentPayload types; only the fields below are read by workspace preflight.
  const binding = {
    enrollment: {
      watcherId: 'watcher-1',
      executionHostId: 'local',
      repoId: 'repo-1',
      worktreeId: 'enrolled-worktree'
    },
    contract: { writeTerritory: ['src/**'] },
    target: {
      kind: 'git',
      executionHostId: 'local',
      workspacePath: '/workspace',
      gitTarget: {
        executionHostId: 'local',
        worktree: { id: 'enrolled-worktree', repoId: 'repo-1', path: '/workspace' }
      }
    }
  } as unknown as ObjectiveSnapshotBinding
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of ExecuteContext; only the fields below are read by workspace preflight.
  const context = {
    snapshot: {
      world: {
        parallel: { effectiveMaxConcurrency: 3, runningCount: 0, dispatches: [] }
      }
    },
    ledger: { watcherId: 'watcher-1', entries: [] },
    lease: { assertHeld: vi.fn(async () => undefined) }
  } as unknown as ExecuteContext<ObjectiveWorld>

  const preparation = prepareObjectiveDispatchWorkspace({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of QuirkyRuntimeService, a class with private fields no object literal can structurally satisfy; only createManagedWorktree is exercised.
    runtime: { createManagedWorktree } as unknown as QuirkyRuntimeService,
    binding,
    context,
    objectiveStore,
    action: {
      kind: 'dispatch-node',
      capability: 'implement',
      visibility: 'local',
      contentIdentity: 'content-1',
      evidenceKey: 'revision-1:node-a',
      revisionId: 'revision-1',
      taskKey: 'node-a',
      depsOrchestrationIds: []
    },
    attemptFingerprint: 'attempt-node-a',
    task: {
      taskKey: 'node-a',
      title: 'Node A',
      spec: 'Build on serial output',
      deps: [],
      criteria: [{ body: 'Node A works', shellCheckable: false, checkCommand: null }],
      declaresDependencyChange: false
    },
    planTaskDigest: 'plan-task-digest'
  })

  await expect(preparation).rejects.toMatchObject({
    name: ObjectiveEnrolledWorkspaceDirtyError.name,
    result: {
      kind: 'paused-dirty',
      paths: ['src/serial-output.ts'],
      pathCount: 1,
      pathsTruncated: false
    }
  })
  expect(createManagedWorktree).not.toHaveBeenCalled()
  expect(setParallelNote).toHaveBeenCalledWith(
    'watcher-1',
    'Merge train paused by operator edits: src/serial-output.ts'
  )
})

const setupCommand = 'pnpm install'
const askRepo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'Repo',
  badgeColor: '#000000',
  addedAt: 0,
  hookSettings: { ...getDefaultRepoHookSettings(), setupRunPolicy: 'ask' }
}

beforeEach(() => {
  loadHooks.mockReset()
  runResolvedHook.mockReset()
})

it('creates the child worktree as an unattended worker, so no saved approval runs its setup', async () => {
  runGit.mockImplementation(async (argv: string[]) => ({
    stdout: argv[0] === 'rev-parse' ? 'base-commit\n' : '',
    stderr: ''
  }))
  classifyDirtyPaths.mockReturnValue({ inside: [], outside: [] })
  const createManagedWorktree = vi.fn<QuirkyRuntimeService['createManagedWorktree']>()
  createManagedWorktree.mockRejectedValue(new Error('stop after the create request'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of ObjectiveStore, a class with private fields no object literal can structurally satisfy; only the methods below are exercised.
  const objectiveStore = {
    getDispatch: () => null,
    saveDispatch: vi.fn(),
    clearParallelNoteWithPrefix: vi.fn()
  } as unknown as ObjectiveStore
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of the large WatcherEnrollment/ObjectiveEnrollmentPayload types; only the fields below are read by the create.
  const binding = {
    enrollment: {
      watcherId: 'watcher-1',
      executionHostId: 'local',
      repoId: 'repo-1',
      worktreeId: 'enrolled-worktree',
      coordinatorIdentity: { handle: 'term_coordinator' }
    },
    contract: { writeTerritory: ['src/**'] },
    target: {
      kind: 'git',
      executionHostId: 'local',
      workspacePath: '/workspace',
      gitTarget: {
        executionHostId: 'local',
        worktree: { id: 'enrolled-worktree', repoId: 'repo-1', path: '/workspace' }
      }
    }
  } as unknown as ObjectiveSnapshotBinding
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of ExecuteContext; only the fields below are read by the create.
  const context = {
    snapshot: {
      world: {
        plan: { nodes: [] },
        parallel: { effectiveMaxConcurrency: 3, runningCount: 0, dispatches: [] }
      }
    },
    ledger: { watcherId: 'watcher-1', entries: [] },
    lease: { assertHeld: vi.fn(async () => undefined) }
  } as unknown as ExecuteContext<ObjectiveWorld>

  await expect(
    prepareObjectiveDispatchWorkspace({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial double of QuirkyRuntimeService, a class with private fields no object literal can structurally satisfy; only createManagedWorktree is exercised.
      runtime: { createManagedWorktree } as unknown as QuirkyRuntimeService,
      binding,
      context,
      objectiveStore,
      action: {
        kind: 'dispatch-node',
        capability: 'implement',
        visibility: 'local',
        contentIdentity: 'content-1',
        evidenceKey: 'revision-1:node-a',
        revisionId: 'revision-1',
        taskKey: 'node-a',
        depsOrchestrationIds: []
      },
      attemptFingerprint: 'attempt-node-a',
      task: {
        taskKey: 'node-a',
        title: 'Node A',
        spec: 'Build node A',
        deps: [],
        criteria: [{ body: 'Node A works', shellCheckable: false, checkCommand: null }],
        declaresDependencyChange: false
      },
      planTaskDigest: 'plan-task-digest'
    })
  ).rejects.toThrow('stop after the create request')

  const request = createManagedWorktree.mock.calls[0]?.[0]
  if (!request) {
    throw new Error('the dispatch never asked for a worktree')
  }
  expect(request).toMatchObject({
    runHooks: false,
    setupDecision: 'run',
    unattendedWorkerSetup: true
  })
  expect(request).not.toHaveProperty('approvedSetupHash')
  expect(request).not.toHaveProperty('cliProvenance')

  loadHooks.mockReturnValue({
    scripts: { setup: setupCommand },
    defaultTabs: [{ title: 'Docs', command: 'echo docs' }, { title: 'Shell' }]
  })
  const prepared = await prepareRuntimeLocalWorktreeSetup({
    request,
    repo: askRepo,
    worktreePath: '/worktrees/child',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settings are read only by the setup runner, which this in-process path never builds.
    settings: {} as never,
    runtimeTarget: undefined,
    shouldUseSetupRunner: false,
    trusted: { [askRepo.id]: { all: { approvedAt: 1 } } }
  })
  expect(prepared).toMatchObject({
    effectiveDecision: 'skip',
    shouldRunSetup: false,
    defaultTabs: { tabs: [{ title: 'Shell' }], runCommands: false }
  })
  expect(runResolvedHook).not.toHaveBeenCalled()
})
