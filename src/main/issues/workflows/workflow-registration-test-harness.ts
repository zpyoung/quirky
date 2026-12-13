import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BotDefinition } from '../../../shared/bots/bot-types'
import type { PinnedPlan } from '../../../shared/issues/workflows/workflow-run-types'
import { BotDatabase } from '../../bots/bot-database'
import { BotRuntime } from '../../bots/bot-runtime'
import { BotStore } from '../../bots/bot-store'
import { createBotWorkflowLauncher } from '../../bots/workflow-bot-launcher'
import { createPipelineCreateHooks } from '../../fork-workstreams/pipeline-create-hooks'
import { createPipelineRunRecord } from '../../fork-workstreams/pipeline-stage-helpers'
import { bugFixDefinition, makeStage } from '../../fork-workstreams/pipeline-test-fixtures'
import { createTodoLauncher } from '../../fork-workstreams/workflow-todo-launcher'
import { createWorkstreamLauncher } from '../../fork-workstreams/workflow-workstream-launcher'
import {
  createWorktreeRunLauncher,
  type WorkflowWorktreePort
} from '../../fork-workstreams/workflow-worktree-launcher'
import { registerWorkstreamLifecyclePipelineHooks } from '../../fork-workstreams/workstream-lifecycle'
import { ProvisioningJournal } from '../../fork-workstreams/workstream-provisioning-journal'
import { WorkstreamService, type WorkstreamPorts } from '../../fork-workstreams/workstream-service'
import { WorkstreamStore } from '../../fork-workstreams/workstream-store'
import type { Workstream } from '../../../shared/fork-workstreams/workstream-types'
import { loadIssue } from '../issues-row-mapping'
import { pinnedDefinition } from './workflow-plan'
import { readRun, readStep } from './workflow-run-rows'
import { pipelineEntry, workflowHarness } from './workflow-engine-fixtures'

export const FIX_PIPELINE = bugFixDefinition({ stages: [makeStage({ id: 'fix', name: 'Fix' })] })

export const SCOUT: BotDefinition = {
  id: 'scout',
  name: 'Scout',
  instructions: 'Triage what you are handed.',
  channels: ['home'],
  schedule: null,
  template: null,
  model: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null
}

/** A workstream store whose next save can be made to fail, as a crash between two effects. */
class FlakyWorkstreamStore extends WorkstreamStore {
  failNextSave = false

  override save(workstream: Workstream): Promise<void> {
    if (this.failNextSave) {
      this.failNextSave = false
      return Promise.reject(new Error('disk full'))
    }
    return super.save(workstream)
  }
}

export type LaunchFault = 'before' | 'after' | null

/** What the outermost process ports do on their next call; each fault is used up by one call. */
export type Faults = {
  worktreeCreate: LaunchFault
  orchestratorLaunch: LaunchFault
  botLaunch: LaunchFault
  fetchTracker: boolean
  ensureProjectGroup: boolean
  createRun: boolean
  applyPipeline: boolean
  /** While set, stopping an orchestrator leaves its session running. */
  stopLeavesSession: boolean
  /** While set, every orchestrator launch fails before a session starts. */
  orchestratorLaunchFails: boolean
  /** While set, the runtime cannot say whether a session exists. */
  probeFails: boolean
}

/**
 * The real workstream service, bot runtime and launcher adapters bound to a real engine and issue
 * store. Only the outermost process ports are stubbed: orchestrator and bot launch, worktree
 * creation and the folder and run records, and those stubs are where a crash is injected.
 */
export function realAdapterHarness() {
  const root = mkdtempSync(join(tmpdir(), 'workflow-real-adapters-'))
  const h = workflowHarness({ bind: false })
  h.changePipeline(pipelineEntry(FIX_PIPELINE))
  const faults: Faults = {
    worktreeCreate: null,
    orchestratorLaunch: null,
    botLaunch: null,
    fetchTracker: false,
    ensureProjectGroup: false,
    createRun: false,
    applyPipeline: false,
    stopLeavesSession: false,
    orchestratorLaunchFails: false,
    probeFails: false
  }
  const calls = {
    worktreesCreated: [] as string[],
    orchestratorSessions: [] as string[],
    folderWorkspaces: [] as string[],
    runs: new Map<string, string>(),
    botSessions: [] as string[],
    libraryReads: 0,
    applied: 0
  }
  const live = new Set<string>()
  let sessionCounter = 0
  const worktrees: { id: string; branch: string; label: string }[] = []
  const homes: string[] = []
  const takeFault = (
    name: 'fetchTracker' | 'ensureProjectGroup' | 'createRun' | 'applyPipeline'
  ) => {
    const armed = faults[name]
    faults[name] = false
    return armed
  }

  const wsDirectory = join(root, 'profile', 'workstreams')
  const wsStore = new FlakyWorkstreamStore(wsDirectory)
  const ports: WorkstreamPorts = {
    workspaceDir: () => join(root, 'quirky', 'workspaces'),
    branchPrefix: () => Promise.resolve(null),
    fetchTracker: () =>
      takeFault('fetchTracker')
        ? Promise.reject(new Error('the tracker is unreachable'))
        : Promise.resolve({}),
    ensureProjectGroup: () =>
      takeFault('ensureProjectGroup')
        ? Promise.reject(new Error('project group unavailable'))
        : Promise.resolve('group-1'),
    createFolderWorkspace: ({ folderPath }) => {
      homes.push(folderPath)
      calls.folderWorkspaces.push(folderPath)
      return Promise.resolve({ id: `fw-${homes.length}` })
    },
    findFolderWorkspaceByPath: (folderPath) => {
      const index = homes.indexOf(folderPath)
      return Promise.resolve(index === -1 ? null : { id: `fw-${index + 1}` })
    },
    removeFolderWorkspace: () => Promise.resolve(),
    mintOrchestratorSessionId: (agent) => `${agent}_session_${(sessionCounter += 1)}`,
    createRun: ({ workstreamId }) => {
      if (takeFault('createRun')) {
        throw new Error('orchestration unavailable')
      }
      const runId = `run_${calls.runs.size + 1}`
      if (workstreamId) {
        calls.runs.set(workstreamId, runId)
      }
      return runId
    },
    findRunByWorkstreamId: (workstreamId) => calls.runs.get(workstreamId) ?? null,
    launchOrchestrator: ({ sessionId, role }) => {
      if (role === 'liaison') {
        return Promise.resolve()
      }
      const fault = faults.orchestratorLaunchFails ? 'before' : faults.orchestratorLaunch
      faults.orchestratorLaunch = null
      if (fault === 'before') {
        return Promise.reject(new Error('the launch never started'))
      }
      calls.orchestratorSessions.push(sessionId)
      live.add(sessionId)
      return fault === 'after' ? Promise.reject(new Error('lost the reply')) : Promise.resolve()
    },
    isSessionLive: (sessionId) =>
      faults.probeFails
        ? Promise.reject(new Error('the runtime cannot be asked'))
        : Promise.resolve(live.has(sessionId)),
    stopOrchestrator: (sessionId) => {
      if (!faults.stopLeavesSession) {
        live.delete(sessionId)
      }
      return Promise.resolve()
    },
    removeMember: () => Promise.resolve(),
    memberExists: () => Promise.resolve(true),
    repoIdentity: ({ repoId, hostId }) => Promise.resolve(`repo:${repoId}@${hostId}`),
    sessionWorkspace: () => Promise.resolve(null),
    attachDestination: () => Promise.reject(new Error('not used')),
    readMemberEvidence: () =>
      Promise.resolve({ exists: true, dirtyFileCount: 0, unpushedCommitCount: 0, review: 'none' }),
    liveWorkerCount: () => 0
  }
  const workstreams = new WorkstreamService({ store: wsStore, ports })
  registerWorkstreamLifecyclePipelineHooks(
    ports,
    createPipelineCreateHooks({
      getEntry: () => {
        calls.libraryReads += 1
        return Promise.reject(new Error('the library is not read for a pinned launch'))
      },
      apply: async (workstreamId, _params, definition) => {
        if (!definition) {
          throw new Error('expected a pinned definition')
        }
        if (takeFault('applyPipeline')) {
          throw new Error('the pipeline could not be applied')
        }
        calls.applied += 1
        await workstreams.mutate(workstreamId, (draft) => {
          draft.pipelineRun = createPipelineRunRecord({
            runId: `prun_${calls.applied}`,
            definition,
            startStageId: definition.stages[0]?.id ?? '',
            oldRun: null,
            at: new Date().toISOString(),
            isSwitch: false
          })
        })
      }
    })
  )
  const journal = new ProvisioningJournal(join(wsDirectory, 'provisioning'))

  const botHome = join(root, 'bot-home')
  mkdirSync(botHome, { recursive: true })
  const botDatabase = new BotDatabase(':memory:')
  const botStore = new BotStore(botDatabase)
  botStore.saveBot(SCOUT)
  let botSession = 0
  const bots = new BotRuntime({
    store: botStore,
    launcher: {
      ensureHome: () =>
        Promise.resolve({
          folderWorkspaceId: 'home',
          workspaceKey: 'folder:home',
          folderPath: botHome
        }),
      mintSessionId: () => `bot-session-${(botSession += 1)}`,
      launch: ({ sessionId }) => {
        const fault = faults.botLaunch
        faults.botLaunch = null
        if (fault === 'before') {
          return Promise.reject(new Error('the bot launch never started'))
        }
        calls.botSessions.push(sessionId)
        return fault === 'after'
          ? Promise.reject(new Error('lost the bot reply'))
          : Promise.resolve({ tabId: null })
      },
      send: () => Promise.resolve(true),
      close: () => Promise.resolve(),
      retireIdle: () => Promise.resolve(),
      lastReply: () => Promise.resolve(null),
      sessionExists: (sessionId) => Promise.resolve(calls.botSessions.includes(sessionId))
    },
    avatar: {
      logUpdate: () => {},
      raise: () => Promise.resolve(),
      orphaned: () => {},
      isLive: () => Promise.resolve(false),
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('unexpected profile request')
    },
    toolFreeProfile: () => {
      throw new Error('unexpected profile request')
    },
    isBotHomeLocation: () => false,
    warn: () => {}
  })

  const worktreePort: WorkflowWorktreePort = {
    findByBranch: ({ branch }) => {
      const found = worktrees.find((worktree) => worktree.branch === branch)
      return Promise.resolve(found ? { worktreeId: found.id, label: found.label } : null)
    },
    create: ({ name, branch }) => {
      const fault = faults.worktreeCreate
      faults.worktreeCreate = null
      if (fault === 'before') {
        return Promise.reject(new Error('git could not create the worktree'))
      }
      const created = { id: `repo-quirky::/work/${name}`, branch, label: name }
      worktrees.push(created)
      calls.worktreesCreated.push(branch)
      return fault === 'after'
        ? Promise.reject(new Error('lost the git reply'))
        : Promise.resolve({ worktreeId: created.id, label: created.label })
    }
  }

  const db = () => h.store.connection()
  const recoverInputs = (stepKey: string) => {
    const [runId, stepId] = stepKey.split('/')
    const run = runId ? readRun(db(), runId) : null
    const step = run && stepId ? readStep(db(), run.id, stepId) : null
    const issue = run ? loadIssue(db(), run.issueUid) : undefined
    return issue && step?.launchIntent ? { issue, intent: step.launchIntent } : null
  }
  const pinned = (plan: PinnedPlan) => pinnedDefinition(db(), plan)
  const launchers = {
    worktreeRun: createWorktreeRunLauncher({
      service: workstreams,
      worktrees: worktreePort,
      pinnedDefinition: pinned,
      workflowName: (runId) => h.engine.getRun(runId).definition.name,
      recoverInputs
    }),
    newWorkstream: createWorkstreamLauncher({
      service: workstreams,
      pinnedDefinition: pinned,
      recoverInputs
    }),
    feedWorkstream: createTodoLauncher(workstreams),
    handToBot: createBotWorkflowLauncher(bots)
  }
  h.ports.planning = {
    ...h.ports.planning,
    workstream: (id) => {
      try {
        const record = workstreams.get(id).workstream
        return Promise.resolve({ id, name: record.name, archived: record.archivedAt !== null })
      } catch {
        return Promise.resolve(null)
      }
    }
  }
  h.ports.worktreeRun = launchers.worktreeRun
  h.ports.newWorkstream = launchers.newWorkstream
  h.ports.feedWorkstream = launchers.feedWorkstream
  h.ports.handToBot = launchers.handToBot
  workstreams.onChanged((workstreamId) => h.engine.noteWorkChanged({ workstreamId }))
  bots.onItemClosed((item) => h.engine.noteWorkChanged({ botItemId: item.id }))
  h.engine.bindPorts(h.ports)

  return {
    h,
    root,
    calls,
    faults,
    live,
    worktrees,
    workstreams,
    store: wsStore,
    journal,
    bots,
    botStore,
    launchers,
    /** Steps holding a slot on this host. */
    slots: (): number => h.engine.hostSettings().activeOnHost,
    dispose: (): void => {
      botDatabase.close()
      rmSync(root, { recursive: true, force: true })
    }
  }
}

export type RealAdapterHarness = ReturnType<typeof realAdapterHarness>
