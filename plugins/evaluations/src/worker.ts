import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { forPairedDevice } from '@quirky/plugin-sdk/paired-text'
import { z } from 'zod'
import {
  buildOverview,
  OVERVIEW_RUN_LIMIT,
  overviewFilter,
  runDurationMs,
  runPurpose
} from './overview/run-overview'
import {
  changeDatasets,
  readDatasets,
  resetDatasets,
  uploadCasePart,
  type WithProjectDb
} from './dataset/dataset-commands'
import { VaultUnavailable } from './dataset/evaluator-vault'
import {
  changeOutcomes,
  outcomeCollector,
  reconcileProject,
  savePullRequest
} from './outcomes/outcome-commands'
import { outcomeOverview, readOutcomes } from './outcomes/outcome-reads'
import {
  changeReviews,
  continueReviews,
  readReviews,
  resetReviews
} from './reviews/review-commands'
import { readDriftCounts } from './drift/drift-counts-client'
import { closeLoopFolders } from './loops/loop-paired-commands'
import { createPipelineRunClient } from './pipeline-run-client'
import {
  BACKGROUND_STEPS,
  deleteMadeFromRuns,
  runBackgroundSteps,
  SECTION_COMMANDS
} from './section-commands'
import { EvaluationsDb } from './store/evaluations-db'
import { RunObservations, stageMayBeTruncated } from './store/run-observations'
import { syncRunHistory, type SyncOutcome } from './sync/run-history-sync'

const PANEL_BUDGET_MS = 10_000
const JOB_BUDGET_MS = 20_000
const REVIEW_BUDGET_MS = 5000
/** With less, a Pipelines that is only slow would be recorded as unreachable. */
const LEAST_SHARE_MS = 1000
const JOB_INTERVAL_MS = 60_000

const readInput = z.discriminatedUnion('view', [
  z.strictObject({
    projectKey: z.string().min(1),
    view: z.literal('overview'),
    filter: overviewFilter,
    limit: z.number().int().min(1).max(OVERVIEW_RUN_LIMIT).default(25)
  }),
  z.strictObject({
    projectKey: z.string().min(1),
    view: z.literal('run'),
    runId: z.string().min(1).max(128)
  })
])
const syncInput = z.strictObject({
  projectKey: z.string().min(1),
  full: z.boolean().default(false)
})
const actionInput = z.strictObject({
  projectKey: z.string().min(1),
  action: z.enum(['pause', 'resume', 'delete'])
})
const driftInput = z.strictObject({ projectKey: z.string().min(1) })
const jobInput = z.object({ lease: z.object({ jobId: z.string(), token: z.string() }) })

let disposed = false

function checkFence(): void {
  if (disposed) {
    throw new Error('stale_generation')
  }
}

async function approvedProjects(context: Context): Promise<string[]> {
  const caller = context.invocation
  if (!caller) {
    throw new Error('scope_denied')
  }
  const { approved } = await context.projects.catalog()
  return approved.filter((key) => caller.projectKeys.includes(key))
}

async function withDb<T>(
  context: Pick<Context, 'profile'>,
  work: (db: EvaluationsDb) => T | Promise<T>
): Promise<T> {
  checkFence()
  const { path, generation } = await context.profile.directory()
  checkFence()
  if (!generation) {
    throw new Error('stale_generation')
  }
  const db = new EvaluationsDb(path, checkFence)
  try {
    return await work(db)
  } finally {
    db.close()
  }
}

async function checkScope(context: Context, projectKey: string): Promise<void> {
  if (!(await approvedProjects(context)).includes(projectKey)) {
    throw new Error('scope_denied')
  }
}

async function withProject<T>(
  context: Context,
  projectKey: string,
  work: (observations: RunObservations, db: EvaluationsDb) => T | Promise<T>
): Promise<T> {
  await checkScope(context, projectKey)
  return withDb(context, (db) => work(new RunObservations(db), db))
}

function projectDb(context: Context): WithProjectDb {
  return async (projectKey, work) => {
    await checkScope(context, projectKey)
    return withDb(context, work)
  }
}

const syncing = new Map<string, Promise<SyncOutcome>>()

/** The panel and the job share one pass per project. */
async function syncProject(
  context: Context,
  db: EvaluationsDb,
  observations: RunObservations,
  projectKey: string,
  deadline: number
): Promise<SyncOutcome> {
  const running = syncing.get(projectKey)
  if (running) {
    const outcome = await running
    if (Date.now() >= deadline || !observations.observation(projectKey).list_pending) {
      return outcome
    }
    return syncProject(context, db, observations, projectKey, deadline)
  }
  const client = createPipelineRunClient(context.requests, deadline)
  const pass = syncRunHistory({ observations, client, projectKey }).then(async (outcome) => {
    // With no time left, a run would be put off without having had its turn.
    if (outcome.complete) {
      await outcomeCollector(db, projectKey).readRuns(client)
    }
    return outcome
  })
  syncing.set(projectKey, pass)
  try {
    return await pass
  } finally {
    syncing.delete(projectKey)
  }
}

async function listProjects(context: Context) {
  const [catalog, allowed] = await Promise.all([
    context.projects.catalog(),
    approvedProjects(context)
  ])
  const labels = new Map([
    ...catalog.projects.map(({ id, displayName }): [string, string] => [
      `project:${id}`,
      displayName
    ]),
    ...catalog.folders.map(({ id, name }): [string, string] => [`folder:${id}`, name])
  ])
  return {
    projects: allowed.map((key) => ({ key, label: labels.get(key) ?? key })),
    canManage: context.invocation?.kind === 'desktop'
  }
}

function readPanel(context: Context, rawInput: unknown) {
  const input = readInput.parse(rawInput)
  const { projectKey } = input
  return withProject(context, projectKey, (observations, db) => {
    const state = observations.observation(projectKey)
    const observation = {
      observing: state.observing,
      provider: state.provider_state,
      syncedAt: state.synced_at,
      listing: state.list_pending,
      unresolvedRuns: observations.unresolvedRuns(projectKey)
    }
    if (input.view === 'run') {
      const run = observations.run(projectKey, input.runId)
      if (!run) {
        return { observation, run: null }
      }
      const related = observations.runs(projectKey)
      return {
        observation,
        run: { ...run, purpose: runPurpose(run.purpose), durationMs: runDurationMs(run) },
        stages: observations
          .stages(projectKey, run.runId)
          .map((stage) => ({ ...stage, mayBeTruncated: stageMayBeTruncated(stage) })),
        parentObserved: related.some(({ runId }) => runId === run.parentRunId),
        childRunIds: related
          .filter(({ parentRunId }) => parentRunId === run.runId)
          .map(({ runId }) => runId)
      }
    }
    const now = Date.now()
    return {
      observation,
      ...buildOverview(observations.runs(projectKey), input.filter, now, input.limit),
      outcomes: outcomeOverview(db, projectKey, input.filter, now)
    }
  })
}

async function readDrift(context: Context, rawInput: unknown) {
  const { projectKey } = driftInput.parse(rawInput)
  await checkScope(context, projectKey)
  const counts = await readDriftCounts(context.requests, projectKey)
  // Counting takes a while, and the project can be taken away meanwhile.
  await checkScope(context, projectKey)
  return { counts }
}

async function followApprovedProjects(context: Context, deadline: number): Promise<void> {
  const projects = await approvedProjects(context)
  await withDb(context, async (db) => {
    const observations = new RunObservations(db)
    const due = projects
      .map((projectKey) => ({
        projectKey,
        checkedAt: observations.observation(projectKey).checked_at ?? 0
      }))
      .sort((a, b) => a.checkedAt - b.checkedAt)
    for (const [index, { projectKey }] of due.entries()) {
      const now = Date.now()
      const left = deadline - now
      if (left < LEAST_SHARE_MS) {
        return
      }
      const share = Math.max(LEAST_SHARE_MS, left / (due.length - index))
      try {
        await syncProject(context, db, observations, projectKey, now + share)
        await reconcileProject(context, db, projectKey, now + share)
      } catch (error) {
        checkFence()
        console.error('Could not observe pipeline runs', projectKey, error)
      }
    }
  })
}

/** Saved before the work, so a crash can't end the schedule. */
async function queueNextTick(context: Context, rawInput: unknown): Promise<void> {
  const { lease } = jobInput.parse(rawInput)
  await context.jobs.checkpoint({
    lease,
    checkpoint: {},
    status: 'queued',
    dueAt: Date.now() + JOB_INTERVAL_MS
  })
}

/** Check output, member keys and workspace IDs can name a path on the host. */
function forCaller(read: (context: Context, input: unknown) => Promise<unknown>) {
  return async (context: Context, input: unknown) => {
    const answer = await read(context, input)
    return context.invocation?.kind === 'paired-device' ? forPairedDevice(answer) : answer
  }
}

export default definePlugin({
  prepare(registry) {
    disposed = false
    resetDatasets()
    resetReviews()
    BACKGROUND_STEPS.forEach((step) => step.reset())
    registry.command('open', () => ({ panelId: 'overview' }))
    registry.command('panel.projects', listProjects)
    registry.command('panel.read', forCaller(readPanel))
    registry.command('panel.sync', async (context, rawInput) => {
      const { projectKey, full } = syncInput.parse(rawInput)
      return withProject(context, projectKey, (observations, db) => {
        if (full) {
          observations.requestFullList(projectKey)
        }
        return syncProject(context, db, observations, projectKey, Date.now() + PANEL_BUDGET_MS)
      })
    })
    registry.command('panel.action', async (context, rawInput) => {
      const { projectKey, action } = actionInput.parse(rawInput)
      if (context.invocation?.kind !== 'desktop') {
        throw new Error('scope_denied')
      }
      return withProject(context, projectKey, async (observations, db) => {
        if (action === 'delete') {
          await closeLoopFolders(context, db, projectKey).catch((error: unknown) => {
            checkFence()
            // With the key lost nobody can read which folders these are, and the runs must still go.
            if (!(error instanceof VaultUnavailable) || error.reason !== 'vault_key_lost') {
              throw error
            }
          })
          db.transaction(() => {
            observations.deleteProject(projectKey)
            deleteMadeFromRuns(db, projectKey)
          })
        } else {
          observations.setObserving(projectKey, action === 'resume')
        }
        return { observing: action === 'resume' }
      })
    })
    registry.command(
      'datasets.read',
      forCaller(async (context, input) => readDatasets(context, input, projectDb(context)))
    )
    registry.command('datasets.upload', (context, input) =>
      uploadCasePart(context, input, projectDb(context))
    )
    registry.command('datasets.act', (context, input) =>
      changeDatasets(context, input, projectDb(context))
    )
    registry.command(
      'reviews.read',
      forCaller(async (context, input) => readReviews(context, input, projectDb(context)))
    )
    registry.command('reviews.act', (context, input) =>
      changeReviews(context, input, projectDb(context))
    )
    registry.command(
      'outcomes.read',
      forCaller(async (context, input) => readOutcomes(context, input, projectDb(context)))
    )
    registry.command('outcomes.act', (context, input) =>
      changeOutcomes(context, input, projectDb(context))
    )
    registry.command('drift.read', forCaller(readDrift))
    registry.on('pullRequest.observed', (context, event) =>
      savePullRequest(context, event, (work) => withDb(context, work))
    )
    registry.command('job.tick', async (context, rawInput) => {
      // Reviews may take longer when the panel started the pass, and the host stops a command at 30 s.
      const reviewDeadline = Date.now() + REVIEW_BUDGET_MS
      await queueNextTick(context, rawInput)
      await continueReviews(
        context,
        await approvedProjects(context),
        projectDb(context),
        reviewDeadline
      ).catch((error: unknown) => {
        checkFence()
        console.error('Could not go on with reviewer comparisons', error)
      })
      await followApprovedProjects(context, Math.min(Date.now(), reviewDeadline) + JOB_BUDGET_MS)
      return { ok: true }
    })
    for (const [id, command] of SECTION_COMMANDS) {
      registry.command(
        id,
        forCaller((context, input) => command(context, input, projectDb(context)))
      )
    }
    if (BACKGROUND_STEPS.length > 0) {
      // A job of its own, so a long experiment can't hold up `job.tick`.
      registry.command('work.tick', async (context, rawInput) => {
        const deadline = Date.now() + JOB_BUDGET_MS
        await queueNextTick(context, rawInput)
        const projects = await approvedProjects(context)
        await runBackgroundSteps(
          BACKGROUND_STEPS,
          (step, share) => step.run(context, projects, projectDb(context), share),
          deadline,
          checkFence
        )
        return { ok: true }
      })
    }
  },
  dispose() {
    disposed = true
  }
})
