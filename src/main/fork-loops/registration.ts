import { join } from 'node:path'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoRoutingConnectionId,
  parseExecutionHostId
} from '../../shared/execution-host'
import { costIsPartial } from '../../shared/fork-loops/adaptive-loop-view'
import { resultQuestionText } from '../../shared/fork-loops/loop-result-text'
import { projectGroupIdFromRepoId } from '../../shared/folder-workspace-worktree'
import { isFolderRepo } from '../../shared/repo-kind'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { agentHookServer } from '../agent-hooks/server'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../git/command-runner/git-exec-file'
import { inspectGitRepoAccessAsync } from '../git/repo-detection'
import { createUnsavedTextGateway } from '../native-chat/turn-review/unsaved-text/unsaved-text-gateway'
import { editorWorkspaceRootIn } from '../native-chat/turn-review/unsaved-text/editor-workspace-root'
import type { Store } from '../persistence'
import { operationKey } from '../plugins/plugin-operation-file'
import { launchFinderOf } from '../plugins/plugin-session-launches'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import {
  bindAdaptiveLoopOperations,
  bindLoopHistory,
  bindLoopNestedWork,
  bindLoopService,
  bindLoopStartDrafts,
  unbindLoopHistory,
  unbindLoopNestedWork
} from '../runtime/rpc/methods/fork-loops/service-binding'
import { currentPluginService } from '../runtime/rpc/methods/plugins'
import { resolveWorktreeHostRouting } from '../runtime/worktree-launch-host-repo'
import { mainProcessState } from '../startup/main-process-state'
import { automationUsageClient } from '../usage/usage-service-protocol'
import { createLoopAgentOperations } from './loop-agent-operations'
import { createLoopDecisionOperations } from './loop-decision-operations'
import { createAgentHostSources } from './loop-agent-host-facts'
import { createLoopAgentServices } from './loop-agent-services'
import type { LoopCallRound } from './loop-call-meter'
import { createLoopRaceOperations } from './loop-race-operations'
import { createRaceTerminals } from './loop-race-terminals'
import { RaceWorkspaces } from './loop-race-workspaces'
import { createRaceWorktrees, setupPolicyIn } from './loop-race-worktrees'
import { LoopRaceTurns } from './loop-race-turn'
import { LoopRaces } from './loop-races'
import { createAdaptiveIterationDetails } from './adaptive-iteration-details'
import { createInputAttribution } from './input-attribution'
import { createIterationObserver } from './iteration-observer'
import { createLoopCheckpointRecording } from './loop-checkpoint-recording'
import { runLoopCheck } from './loop-check'
import { loopBudgetSummary } from './loop-budget-accounting'
import { LoopDatabase, LoopStoreError } from './loop-database'
import { LoopHandoffRecords } from './loop-handoff-records'
import { refereeHandoffAdvice } from './loop-referee'
import { LoopRefereeRecords } from './loop-referee-records'
import { diffSnapshots, snapshotWorkingTree } from './loop-diff'
import type { LoopEvidenceTools, LoopTargets } from './loop-driver'
import { evaluateIteration } from './loop-evaluator'
import { createLoopFlowQueries } from './loop-flow-queries'
import { createLoopFrozenInputs } from './loop-frozen-inputs'
import { createLoopTrajectoryFindings } from './loop-trajectory-source'
import { getTraceObservation } from '../trace-observation/runtime-trace-observation'
import { localCatalog } from '../trace-observation/trace-observation-startup'
import { readAgentSessionRecordStore } from '../runtime/orchestration/structured-session-lineage'
import { forwardLoopChangesToRenderer } from './loop-ipc-forward'
import { LoopHistory } from './loop-history'
import { createLocalLoopFilesystem } from './loop-notes-file'
import { resolveAvatarItem } from '../avatar/avatar-offer'
import { createNestedAgents } from './loop-nested-agents'
import { LoopNestedWork } from './loop-nested-work'
import { LoopNestedWorkStore } from './loop-nested-work-store'
import { unconfirmedAgentsIn } from './loop-unconfirmed-agents'
import { createLoopItemResolver, notifyLoop } from './loop-notify'
import { sessionReaderOf } from './loop-attempt-spending'
import { LoopAttemptRecorder } from './loop-attempt-recording'
import { LoopAttemptStore } from './loop-attempt-store'
import { createLoopCallMeter } from './loop-budget-call-meter'
import { LoopBudgetLedger } from './loop-budget-ledger'
import { createLoopBudgetOperations } from './loop-budget-operations'
import { LoopBudgetStore } from './loop-budget-store'
import { createObjectiveDrafter } from './loop-objective-draft'
import { createLoopOwnerDecisions, proposeLoopDecision } from './loop-owner-decisions'
import { RESET_EXECUTOR } from './loop-reset-approval'
import { restoreExecutor } from './loop-restore-decision'
import { createLoopRubricAssessor, type LoopRubricAssessor } from './loop-rubric-assessor'
import { LoopService } from './loop-service'
import { createLoopSessionUsage } from './loop-session-usage'
import { loopStartDraftChecks } from './loop-start-draft-checks'
import { LoopStartDrafts } from './loop-start-drafts'
import { LoopStore } from './loop-store'
import { createLoopWorkspaceWriters } from './loop-workspace-writers'
import {
  createLoopSessionTotalsReader,
  readUsageLimit,
  readUsageTotals,
  type LoopUsageDeps
} from './loop-usage'

type LoopTargetRuntime = {
  showManagedWorktree(
    selector: string
  ): Promise<{ repoId: string; path: string; hostId?: string | null }>
}

/** A folder workspace has no repo row, so only its folder says whether Git works there. */
async function isFolderWithoutGit(path: string): Promise<boolean> {
  const { isRepo, ownershipError } = await inspectGitRepoAccessAsync(path)
  return !isRepo && ownershipError === undefined
}

export async function resolveLoopTargets(
  runtime: LoopTargetRuntime,
  store: Pick<Store, 'getRepo' | 'getRepos'>,
  worktreeId: string
): Promise<LoopTargets> {
  const worktree = await runtime.showManagedWorktree(`id:${worktreeId}`)
  const routing = resolveWorktreeHostRouting(store.getRepos(), worktree)
  const executionHostId = routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID
  const host = parseExecutionHostId(executionHostId)
  const path: string = worktree.path
  if (!host || host.kind === 'runtime') {
    throw new LoopStoreError(
      'loop_check_unsupported_host',
      'Loops cannot run on a paired Quirky runtime host.'
    )
  }
  if (host.kind === 'local') {
    const repo = store.getRepo(worktree.repoId)
    const isFolder =
      projectGroupIdFromRepoId(worktree.repoId) === null
        ? repo !== undefined && isFolderRepo(repo)
        : await isFolderWithoutGit(path)
    const kind = isFolder ? 'folder' : 'git'
    return {
      executionHostId,
      check: { type: 'local', cwd: path },
      workspace: {
        kind,
        workspacePath: path,
        fs: createLocalLoopFilesystem(),
        runGit:
          kind === 'git'
            ? (args, options) =>
                gitExecFileAsync(args, {
                  cwd: path,
                  ...(options?.env ? { env: { ...process.env, ...options.env } } : {})
                })
            : null,
        ...(kind === 'git'
          ? {
              runGitBytes: async (args) =>
                (await gitExecFileAsyncBuffer(args, { cwd: path })).stdout
            }
          : {})
      }
    }
  }
  throw new SshHostNotServedError(host.targetId)
}

function createEvidenceTools(
  store: Store,
  rubrics: Pick<LoopRubricAssessor, 'assess' | 'compare'>
): LoopEvidenceTools {
  const usage: LoopUsageDeps = {
    isSshWorktree: (worktreeId) => {
      const repo = store.getRepo(getRepoIdFromWorktreeId(worktreeId))
      return repo ? getRepoRoutingConnectionId(repo) !== null : false
    },
    getProviderSessionIdentities: () => agentHookServer.getProviderSessionIdentities(),
    readSessionTotals: (args) => {
      const endpoint = mainProcessState.usage
      return createLoopSessionTotalsReader({
        claudeUsage: endpoint && automationUsageClient(endpoint, 'claudeUsage'),
        codexUsage: endpoint && automationUsageClient(endpoint, 'codexUsage')
      })(args)
    }
  }
  return {
    snapshotTree: snapshotWorkingTree,
    diffTrees: diffSnapshots,
    runCheck: (config, target, signal) => runLoopCheck({ config }, target, undefined, signal),
    evaluate: evaluateIteration,
    assessRubric: rubrics.assess,
    compareVersions: rubrics.compare,
    ...createLoopSessionUsage(usage),
    readUsage: (paneKey, worktreeId, agent) => readUsageTotals(paneKey, worktreeId, agent, usage),
    readUsageLimit: (agent) =>
      readUsageLimit(agent, {
        getRateLimitState: () => {
          if (!mainProcessState.rateLimits) {
            throw new Error('Rate limits are not initialized')
          }
          return mainProcessState.rateLimits.getState()
        }
      })
  }
}

/** Builds the loop service for this runtime; the database opens on first use. */
export function startLoops(
  runtime: QuirkyRuntimeService,
  store: Store,
  isServeMode: boolean
): LoopService {
  const database = new LoopDatabase(() => store.getProfileStorageDirectory())
  const loopStore = new LoopStore(database)
  const refereeRecords = new LoopRefereeRecords(database)
  const inputAttribution = createInputAttribution(runtime)
  const rubricAssessor = createLoopRubricAssessor({ database })
  const ownerDecisions = createLoopOwnerDecisions({
    database,
    executors: { restore: restoreExecutor(() => service.checkpoints()), reset: RESET_EXECUTOR }
  })
  const budgetStore = new LoopBudgetStore(database)
  const ledger = new LoopBudgetLedger(database, budgetStore)
  const tools = createEvidenceTools(store, rubricAssessor)
  const targets = (worktreeId: string): Promise<LoopTargets> =>
    resolveLoopTargets(runtime, store, worktreeId)
  const loopFiles = (folder: string) => (): string =>
    join(store.getProfileStorageDirectory(), 'fork-loops', folder)
  const workspaceRoot = (workspaceId: string): string | null =>
    editorWorkspaceRootIn(store, workspaceId)
  const checkpoints = createLoopCheckpointRecording({
    database,
    loops: loopStore,
    tools,
    targets,
    artifactRoot: loopFiles('artifacts'),
    exportRoot: loopFiles('restored'),
    writers: createLoopWorkspaceWriters({
      store: loopStore,
      agentStatus: () => agentHookServer.getStatusSnapshot(),
      hasWorkingTerminalAgent: (workspaceId, exceptPanes) =>
        runtime.hasWorkingTerminalAgent(workspaceId, exceptPanes),
      workspaceRoot
    }),
    unsavedText: createUnsavedTextGateway({
      runtime,
      workspaceRoot
    }),
    spendingIsKnown: (loop) => {
      try {
        return !costIsPartial({ budget: loopBudgetSummary(loop, ledger.read(loop)) })
      } catch {
        return false
      }
    }
  })
  const attemptStore = new LoopAttemptStore(database)
  const attempts = new LoopAttemptRecorder({
    store: loopStore,
    attempts: attemptStore,
    ledger,
    restores: checkpoints.store,
    now: Date.now
  })
  const meterFor = (round: LoopCallRound) => createLoopCallMeter(ledger, round, Date.now)
  const changed = (loopId: string): void => void service.refresh(loopId)
  const hostSources = createAgentHostSources({
    runtime,
    settings: () => store.getSettings(),
    readUsageLimit: tools.readUsageLimit
  })
  const agentServices = createLoopAgentServices({
    database,
    loops: loopStore,
    attempts: attemptStore,
    recorder: attempts,
    ledger,
    sources: hostSources,
    meterFor,
    changed
  })
  const readResource = createLoopFrozenInputs(
    currentPluginService,
    (loopId) => loopStore.getLoop(loopId)?.name
  )
  const observer = createIterationObserver({
    runtime,
    hookSource: agentHookServer,
    inputAttribution
  })
  const races = new LoopRaces({
    loops: loopStore,
    store: checkpoints.races,
    ledger,
    tools,
    checkpoints: checkpoints.checkpoints,
    checkpointStore: checkpoints.store,
    restores: checkpoints.restores,
    artifacts: checkpoints.artifacts,
    sessions: createRaceTerminals({
      runtime,
      observer,
      inputAttribution,
      tools,
      hostSources,
      now: Date.now
    }),
    workspaces: new RaceWorkspaces({
      store: checkpoints.races,
      worktrees: createRaceWorktrees(runtime),
      artifacts: checkpoints.artifacts,
      tools,
      targets
    }),
    targets,
    readResource,
    setupPolicy: (worktreeId) => setupPolicyIn(store, worktreeId),
    meterFor,
    changed,
    now: Date.now
  })
  const nestedWorkStore = new LoopNestedWorkStore(database)
  const nestedWork = new LoopNestedWork({
    ensureStarted: () => service.start(),
    loops: loopStore,
    store: nestedWorkStore,
    budget: budgetStore,
    ledger,
    agents: createNestedAgents({
      runtime,
      tools,
      paneSession: (paneKey) =>
        agentHookServer
          .getProviderSessionIdentities()
          .findLast((identity) => identity.paneKey === paneKey) ?? null,
      findLaunch: ({ pluginKey, projectKey, operationId }) =>
        launchFinderOf(runtime)?.(operationKey(pluginKey, projectKey, operationId))
    }),
    raceWorkers: (loopId) => races.panesOf(loopId),
    runtime,
    changed,
    now: Date.now
  })
  const service: LoopService = new LoopService({
    store: loopStore,
    runtime,
    driverDeps: {
      observer,
      inputAttribution,
      tools,
      targets,
      handoffs: {
        records: new LoopHandoffRecords(database),
        advice: refereeHandoffAdvice(loopStore, refereeRecords),
        readResource
      },
      referee: { records: refereeRecords },
      flowQueries: createLoopFlowQueries(currentPluginService),
      checkpoints,
      propose: (loopId, proposal) => {
        proposeLoopDecision({ database, store: loopStore }, loopId, proposal)
      },
      ledger,
      attempts,
      trajectoryFindings: createLoopTrajectoryFindings({
        traceObservation: () => getTraceObservation(runtime),
        recordStore: () => readAgentSessionRecordStore(),
        catalog: () => localCatalog(runtime, store),
        loopOf: (loopId) => loopStore.getLoop(loopId),
        attemptsOf: (loopId) => attempts.recent(loopId),
        budgetStateOf: (loop) => {
          try {
            return ledger.read(loop).state
          } catch {
            return null
          }
        }
      }),
      agents: agentServices.agents,
      agentServices,
      meterFor,
      raceTurns: new LoopRaceTurns({ races, attempts }),
      raceWorker: (opId) => races.worker(opId),
      nestedWork,
      verifies: (loopId) => races.verifies(loopId)
    },
    notify: (loop, event, detail) => {
      const waitsForDecision = ownerDecisions.view(loop.id)?.pending !== undefined
      const question =
        event === 'paused' || event === 'cap-reached'
          ? checkpoints.checkpoints.openChoice(loop)
          : undefined
      const shown = [detail, question && resultQuestionText(question)].filter(Boolean).join('. ')
      notifyLoop(store, { ...loop, waitsForDecision }, event, shown || undefined)
    },
    ownerDecisions,
    races,
    unconfirmedAgents: unconfirmedAgentsIn(nestedWorkStore),
    iterationDetails: createAdaptiveIterationDetails({
      store: loopStore,
      judgments: rubricAssessor.judgments,
      restores: checkpoints.store
    }),
    closeDatabase: () => {
      // a later read would open the file again
      unbindLoopHistory(runtime)
      unbindLoopNestedWork(runtime)
      database.close()
    }
  })
  bindLoopService(runtime, service)
  bindLoopNestedWork(runtime, nestedWork)
  bindLoopHistory(runtime, new LoopHistory(database, budgetStore))
  bindLoopStartDrafts(
    runtime,
    new LoopStartDrafts({
      ...loopStartDraftChecks(currentPluginService),
      profileDirectory: () => store.getProfileStorageDirectory(),
      create: (input, start) => service.create(input, start),
      findLoop: (loopId) => {
        const loop = service.get(loopId)
        return (
          loop && {
            name: loop.name,
            hasIterated: loopStore.listIterations(loopId, { limit: 1 }).length > 0
          }
        )
      }
    })
  )
  bindAdaptiveLoopOperations(runtime, {
    draftObjective: createObjectiveDrafter(),
    ...createLoopBudgetOperations({
      service,
      store: loopStore,
      ledger,
      attempts,
      readSession: sessionReaderOf({
        tools,
        runtime,
        inputAttribution,
        agents: agentServices.agents,
        raceWorker: (opId) => races.worker(opId)
      }),
      raceWorkersOf: (loopId) => races.panesOf(loopId),
      runtime,
      nestedWork
    }),
    ...createLoopAgentOperations({ service, store: loopStore, agentServices, races, runtime }),
    ...createLoopRaceOperations({
      service,
      store: loopStore,
      races,
      ownerDecisions,
      wake: (loopId, caller) => service.wake(loopId, caller),
      runtime
    }),
    ...createLoopDecisionOperations({ service, store: loopStore, ownerDecisions, races, runtime })
  })
  service.onChange(createLoopItemResolver(resolveAvatarItem))
  if (!isServeMode) {
    forwardLoopChangesToRenderer(service)
  }
  return service
}
