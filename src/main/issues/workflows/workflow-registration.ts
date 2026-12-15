import { join } from 'node:path'
import { app } from 'electron'
import type Database from '../../sqlite/sync-database'
import type { WorkflowValidationContext } from '../../../shared/issues/workflows/workflow-validation'
import { AVATAR_LOCAL_HOST_ID } from '../../avatar/avatar-rpc-port'
import type { BotRuntime } from '../../bots/bot-runtime'
import { createBotWorkflowLauncher } from '../../bots/workflow-bot-launcher'
import { getNeedsYouLedger } from '../../needs-you/needs-you-ledger'
import { getActiveNotificationDeliveryService } from '../../notifications/notification-delivery-service'
import type { Store } from '../../persistence'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { bindNeedsYouWorkflows } from '../../runtime/rpc/methods/needs-you'
import { readProject } from '../issues-projects'
import type { IssuesService } from '../issues-service'
import { SYSTEM_ORIGIN, errorText } from './workflow-engine-context'
import { WorkflowAttention } from './workflow-attention'
import type { WorkflowRuntimePorts } from './workflow-launch-ports'
import { createLineageResolver } from './workflow-registration-lineage'
import { createRuntimePlanning } from './workflow-registration-planning'
import { createRuntimeReviewProbe } from './workflow-registration-review'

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

/** Native pipelines were extracted into plugins/pipelines; native workflow port reports unavailable. */
function pipelinePort(): WorkflowRuntimePorts['pipelines'] {
  return {
    get: () => Promise.reject(new Error('Pipelines are unavailable')),
    list: () => Promise.resolve([]),
    onChanged: () => () => undefined
  }
}

type Hosts = { bots: BotRuntime | null }

function followValidationContext(
  db: Database.Database,
  hosts: Hosts,
  botsAvailable: boolean
): { provider(projectKey: string): WorkflowValidationContext; stop(): void } {
  return {
    provider: (projectKey) => ({
      isFolderProject: projectKey.startsWith(FOLDER_KEY_PREFIX),
      pipelines: [],
      repoIds: readProject(db, projectKey)?.sourceRepoIds ?? [],
      workstreams: [],
      bots: hosts.bots?.store.listBots().map(({ id }) => ({ id })) ?? [],
      botsAvailable
    }),
    stop: () => undefined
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
  const hosts: Hosts = { bots: options.bots }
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

  const ports: WorkflowRuntimePorts = {
    worktreeRun: null,
    newWorkstream: null,
    feedWorkstream: null,
    handToBot: bots ? createBotWorkflowLauncher(bots) : null,
    review: createRuntimeReviewProbe(runtime, store),
    attention,
    planning: createRuntimePlanning(runtime, store, { bots }),
    lineageForActor: createLineageResolver({ bots }),
    pipelines: pipelinePort()
  }

  const validation = followValidationContext(db, hosts, bots !== null)
  engine.setValidationContext(validation.provider)

  const files = engine.createFileStore(() =>
    join(store.getProfileStorageDirectory(), WORKFLOWS_DIRECTORY)
  )
  void files
    .materializeAll()
    .catch((error: unknown) => warn(`could not write workflow files: ${errorText(error)}`, error))
    .finally(() => files.watch())

  const stopFollowing = [
    service.onChange((change) => moveRekeyedProjects(db, files, change.projectKeys)),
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
