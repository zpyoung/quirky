import { join } from 'node:path'
import { app } from 'electron'
import type Database from '../../sqlite/sync-database'
import type { PipelineLibraryEntry } from '../../../shared/fork-workstreams/workstream-pipeline-types'
import type { PinnedPlan } from '../../../shared/issues/workflows/workflow-run-types'
import type { WorkflowValidationContext } from '../../../shared/issues/workflows/workflow-validation'
import { AVATAR_LOCAL_HOST_ID } from '../../avatar/avatar-rpc-port'
import type { BotRuntime } from '../../bots/bot-runtime'
import { createBotWorkflowLauncher } from '../../bots/workflow-bot-launcher'
import { createTodoLauncher } from '../../fork-workstreams/workflow-todo-launcher'
import { createWorkstreamLauncher } from '../../fork-workstreams/workflow-workstream-launcher'
import { createWorktreeRunLauncher } from '../../fork-workstreams/workflow-worktree-launcher'
import type { WorkstreamService } from '../../fork-workstreams/workstream-service'
import { getNeedsYouLedger } from '../../needs-you/needs-you-ledger'
import { getActiveNotificationDeliveryService } from '../../notifications/notification-delivery-service'
import type { Store } from '../../persistence'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { requireWorkstreamPipelines } from '../../runtime/rpc/methods/fork-workstreams/pipelines'
import { bindNeedsYouWorkflows } from '../../runtime/rpc/methods/needs-you'
import { loadIssue } from '../issues-row-mapping'
import { readProject } from '../issues-projects'
import type { IssuesService } from '../issues-service'
import { SYSTEM_ORIGIN, errorText } from './workflow-engine-context'
import { WorkflowAttention } from './workflow-attention'
import type { WorkflowRuntimePorts } from './workflow-launch-ports'
import { pinnedDefinition } from './workflow-plan'
import { createLineageResolver } from './workflow-registration-lineage'
import { createRuntimePlanning } from './workflow-registration-planning'
import { createRuntimeReviewProbe } from './workflow-registration-review'
import { createRuntimeWorktreePort } from './workflow-registration-worktrees'
import { readRun, readStep } from './workflow-run-rows'

const WORKFLOWS_DIRECTORY = join('issues', 'workflows')
const FOLDER_KEY_PREFIX = 'folder:'

function warn(message: string, error?: unknown): void {
  console.warn(`[issue-workflows] ${message}`, error ?? '')
}

/**
 * The issues database connection, for reads the engine's facade does not offer. A write that
 * changes nothing hands over its scope, whose handle stays valid for the life of the store.
 */
function issuesConnection(service: IssuesService): Database.Database {
  return service.writeForWorkflow(SYSTEM_ORIGIN, (scope) => scope.db).value
}

function libraryOf(runtime: QuirkyRuntimeService) {
  try {
    return requireWorkstreamPipelines(runtime).store
  } catch {
    return null
  }
}

/** A pipeline library port that tolerates a host where the library is not available. */
function pipelinePort(runtime: QuirkyRuntimeService): WorkflowRuntimePorts['pipelines'] {
  return {
    get: (id) => {
      const library = libraryOf(runtime)
      return library ? library.get(id) : Promise.reject(new Error('Pipelines are unavailable'))
    },
    list: () => libraryOf(runtime)?.list() ?? Promise.resolve([]),
    onChanged: (listener) => libraryOf(runtime)?.onChanged(listener) ?? (() => undefined)
  }
}

/** Runs `task` now and again once if asked while it runs, so a burst of changes costs two reads. */
function coalesced(task: () => Promise<void>): () => void {
  let running = false
  let again = false
  return () => {
    if (running) {
      again = true
      return
    }
    running = true
    void (async () => {
      do {
        again = false
        try {
          await task()
        } catch (error) {
          warn('could not refresh what workflows validate against', error)
        }
      } while (again)
      running = false
    })()
  }
}

type Hosts = { workstreams: WorkstreamService | null; bots: BotRuntime | null }

/**
 * What validation checks names against. The lists change when pipelines, workstreams or bots
 * do, so each is read from a copy that follows those changes.
 */
function followValidationContext(
  runtime: QuirkyRuntimeService,
  db: Database.Database,
  hosts: Hosts,
  botsAvailable: boolean
): { provider(projectKey: string): WorkflowValidationContext; stop(): void } {
  let pipelines: readonly PipelineLibraryEntry[] = []
  let workstreams: { id: string }[] = []
  const refreshPipelines = coalesced(async () => {
    pipelines = (await libraryOf(runtime)?.list()) ?? []
  })
  const refreshWorkstreams = coalesced(async () => {
    workstreams = ((await hosts.workstreams?.list({})) ?? []).map(({ id }) => ({ id }))
  })
  refreshPipelines()
  refreshWorkstreams()
  const stops = [
    libraryOf(runtime)?.onChanged(refreshPipelines),
    hosts.workstreams?.onChanged(refreshWorkstreams)
  ]
  return {
    provider: (projectKey) => ({
      isFolderProject: projectKey.startsWith(FOLDER_KEY_PREFIX),
      pipelines,
      repoIds: readProject(db, projectKey)?.sourceRepoIds ?? [],
      workstreams,
      bots: hosts.bots?.store.listBots().map(({ id }) => ({ id })) ?? [],
      botsAvailable
    }),
    stop: () => {
      for (const stop of stops) {
        stop?.()
      }
    }
  }
}

/**
 * Binds the launchers and host services to the engine core, starts its files and tick, and
 * stops it all when the app quits. Runs for the desktop and for `quirky serve` alike; bots do
 * not run on a serve host, so hand to bot is unbound there. Returns the stop function, or null
 * when issues are unavailable.
 */
export function startIssueWorkflows(
  runtime: QuirkyRuntimeService,
  store: Store,
  options: { isServeMode: boolean } & Hosts
): (() => void) | null {
  const engine = runtime.getIssueWorkflowEngine()
  if (!engine) {
    return null
  }
  const service = runtime.requireIssuesService()
  const db = issuesConnection(service)
  const hosts: Hosts = { workstreams: options.workstreams, bots: options.bots }
  const bots = options.isServeMode ? null : options.bots

  const attention = new WorkflowAttention({
    hostId: AVATAR_LOCAL_HOST_ID,
    ledger: () => getNeedsYouLedger(),
    delivery: () => getActiveNotificationDeliveryService(),
    dispatchMobile: (event) => runtime.dispatchMobileNotification(event),
    stepNeedsAttention: (runId, stepId) => {
      try {
        return Boolean(
          engine.getRun(runId).steps.find((step) => step.stepId === stepId)?.needsAttention
        )
      } catch {
        return false
      }
    },
    now: () => Date.now(),
    warn
  })

  const readPinned = (plan: PinnedPlan) => pinnedDefinition(db, plan)
  const workflowName = (runId: string): string => {
    try {
      return engine.getRun(runId).definition.name
    } catch {
      return 'workflow'
    }
  }
  const recoverInputs = (stepKey: string) => {
    const [runId, stepId] = stepKey.split('/')
    const run = runId ? readRun(db, runId) : null
    const step = run && stepId ? readStep(db, run.id, stepId) : null
    const issue = run ? loadIssue(db, run.issueUid) : undefined
    return issue && step?.launchIntent ? { issue, intent: step.launchIntent } : null
  }

  const workstreams = hosts.workstreams
  const ports: WorkflowRuntimePorts = {
    worktreeRun: workstreams
      ? createWorktreeRunLauncher({
          service: workstreams,
          worktrees: createRuntimeWorktreePort(runtime),
          pinnedDefinition: readPinned,
          workflowName,
          recoverInputs
        })
      : null,
    newWorkstream: workstreams
      ? createWorkstreamLauncher({
          service: workstreams,
          pinnedDefinition: readPinned,
          recoverInputs
        })
      : null,
    feedWorkstream: workstreams ? createTodoLauncher(workstreams) : null,
    handToBot: bots ? createBotWorkflowLauncher(bots) : null,
    review: createRuntimeReviewProbe(runtime, store),
    attention,
    planning: createRuntimePlanning(runtime, store, { workstreams, bots }),
    lineageForActor: createLineageResolver({ workstreams, bots }),
    pipelines: pipelinePort(runtime)
  }

  const validation = followValidationContext(runtime, db, hosts, bots !== null)
  engine.setValidationContext(validation.provider)

  const files = engine.createFileStore(() =>
    join(store.getProfileStorageDirectory(), WORKFLOWS_DIRECTORY)
  )
  const projectKeys = db
    .prepare('SELECT DISTINCT project_key FROM workflows')
    .all()
    .map((row) => String(row.project_key))
  void Promise.all(projectKeys.map((key) => files.materialize(key)))
    .catch((error: unknown) => warn(`could not write workflow files: ${errorText(error)}`, error))
    .finally(() => files.watch())

  const stopFollowing = [
    service.onChange((change) => moveRekeyedProjects(db, files, change.projectKeys)),
    workstreams?.onChanged((workstreamId) => engine.noteWorkChanged({ workstreamId })),
    bots?.onItemClosed((item) => engine.noteWorkChanged({ botItemId: item.id }))
  ]
  engine.setOnPassed(() => attention.reconcileNeedsAttention())
  bindNeedsYouWorkflows(runtime, engine)
  engine.bindPorts(ports)
  engine.start()

  let stopped = false
  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    for (const unfollow of stopFollowing) {
      unfollow?.()
    }
    validation.stop()
    engine.stop()
    engine.setOnPassed(undefined)
    engine.bindPorts(null)
    files.stop()
  }
  app.once('will-quit', stop)
  return stop
}

/** After a project key changed, moves its workflow files; the rows have already moved. */
function moveRekeyedProjects(
  db: Database.Database,
  files: { moveProject(fromKey: string, toKey: string): Promise<void> },
  changedKeys: string[]
): void {
  if (changedKeys.length < 2) {
    return
  }
  try {
    const rows = db
      .prepare(
        `SELECT old_key, project_key FROM project_key_aliases
         WHERE old_key IN (SELECT value FROM json_each(?))`
      )
      .all(JSON.stringify(changedKeys))
    for (const row of rows) {
      const from = String(row.old_key)
      const to = String(row.project_key)
      if (changedKeys.includes(to)) {
        files.moveProject(from, to).catch((error: unknown) => warn('could not move files', error))
      }
    }
  } catch (error) {
    warn('could not look for a re-keyed project', error)
  }
}
