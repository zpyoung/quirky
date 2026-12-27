import type { Context, Registry } from '@quirky/plugin-sdk'
import {
  artifactsGetParams,
  runsEvidenceParams,
  runsGetParamsV2,
  runsListParamsV2,
  runsSnapshotParams
} from './contracts/pipelines-exports-v2'
import { rechecksReportParams, runsRechecksParams } from './contracts/pipelines-rechecks-v1'
import type { RunHistoryStore } from './history/run-history'
import {
  correlateStageEvidence,
  MAX_CORRELATION_ATTEMPTS,
  MAX_CORRELATION_RECORDS
} from './history/evidence-correlation'
import { recheckPage } from './replay/recheck-records'
import { recheckReport } from './replay/recheck-report'
import { runDetailPageV2, runSnapshotV2, runSummaryV2 } from './replay/run-exports-v2'
import type { OpenedPluginContext } from './worker-providers'

/** Reads for replay: whole run details, launch snapshots, evidence, artifact bodies and rechecks. */
export function registerReplayProviders(
  registry: Registry,
  deps: {
    openContextDb: (context: Context) => Promise<OpenedPluginContext>
    singleProject: (context: Context, approved: Set<string>) => string
    syncProjectUsage: (
      context: Context,
      history: RunHistoryStore,
      projectKey: string
    ) => Promise<void>
  }
): void {
  const read = <Params, Result>(
    name: string,
    params: { parse(input: unknown): Params },
    answer: (
      opened: OpenedPluginContext,
      projectKey: string,
      input: Params,
      context: Context
    ) => Result | null | Promise<Result | null>
  ) =>
    registry.command(name, async (context, rawInput) => {
      const input = params.parse(rawInput ?? {})
      const opened = await deps.openContextDb(context)
      try {
        const projectKey = deps.singleProject(context, opened.approved)
        const found = await answer(opened, projectKey, input, context)
        if (found === null) {
          // The same answer whether it never existed or belongs to another project.
          throw new Error('not_found')
        }
        return found
      } finally {
        opened.db.close()
      }
    })

  read(
    'provide.v2.runs.list',
    runsListParamsV2,
    async ({ history, runs }, projectKey, query, context) => {
      await deps.syncProjectUsage(context, history, projectKey)
      const page = history.listRuns(projectKey, query)
      return { ...page, runs: page.runs.map((run) => runSummaryV2(runs, projectKey, run)) }
    }
  )
  read(
    'provide.v2.runs.get',
    runsGetParamsV2,
    async ({ history, runs }, projectKey, { runId, cursor }, context) => {
      await deps.syncProjectUsage(context, history, projectKey)
      return runDetailPageV2(runs, projectKey, runId, cursor)
    }
  )
  read('provide.v2.runs.snapshot', runsSnapshotParams, ({ runs }, projectKey, { runId }) => {
    const run = runs.getRun(projectKey, runId)
    if (!run) {
      return null
    }
    runs.replay.recordHistorical(run)
    return runSnapshotV2(runs, projectKey, runId)
  })
  read('provide.v2.runs.evidence', runsEvidenceParams, ({ runs }, projectKey, query) => {
    const run = runs.getRun(projectKey, query.runId)
    if (!run) {
      return null
    }
    runs.replay.recordHistorical(run)
    const page = runs.replay.ledger.page(projectKey, {
      runId: query.runId,
      stageId: query.stageId,
      record: query.record,
      cursor: query.cursor,
      limit: query.limit
    })
    if (!query.correlation) {
      return { runId: query.runId, ...page }
    }
    if (runs.replay.ledger.keys(projectKey, query.runId).size > MAX_CORRELATION_RECORDS) {
      return {
        runId: query.runId,
        ...page,
        correlation: { attempts: [], unreadableKeys: [], truncated: true }
      }
    }
    const derived = correlateStageEvidence(
      runs.replay.ledger.records(projectKey, query.runId),
      query.runId
    )
    const truncated =
      derived.attempts.length > MAX_CORRELATION_ATTEMPTS ||
      derived.unreadableKeys.length > MAX_CORRELATION_ATTEMPTS
    return {
      runId: query.runId,
      ...page,
      correlation: {
        attempts: derived.attempts.slice(0, MAX_CORRELATION_ATTEMPTS),
        unreadableKeys: derived.unreadableKeys.slice(0, MAX_CORRELATION_ATTEMPTS),
        truncated
      }
    }
  })
  read('provide.runs.rechecks', runsRechecksParams, ({ runs }, projectKey, { runId, cursor }) => {
    const run = runs.getRun(projectKey, runId)
    return run ? recheckPage(run, runs.replay.ledger.records(projectKey, runId), cursor) : null
  })
  read(
    'provide.rechecks.report',
    rechecksReportParams,
    async ({ history, runs }, projectKey, { runIds }, context) => {
      await deps.syncProjectUsage(context, history, projectKey)
      return recheckReport(runs, projectKey, runIds)
    }
  )
  read(
    'provide.v2.artifacts.get',
    artifactsGetParams,
    ({ runs }, projectKey, { artifactId, offset }) =>
      runs.replay.artifacts.read(projectKey, artifactId, offset)
  )
}
