import type { Context, Registry } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { scopeToken } from './contracts/workstreams-scope-v1'
import type { PipelineRunRecord } from './engine/run-state'
import { redactDiagnostic } from './history/usage-cost-rollup'
import { advanceStageFromRequest } from './stage-advance-request'
import { buildRuntimeCoordinators, type OpenedPluginContext } from './worker-providers'
import { syncScopeEventsBeforeAnswer } from './worker-scope-events'

const target = z.strictObject({ scopeId: scopeToken })
const operation = target.extend({ operationId: scopeToken })
const selection = { pipelineId: z.string().min(1), startStageId: z.string().min(1).optional() }
const active = operation.extend({
  runId: scopeToken,
  expectedRevision: z.number().int().positive()
})
const control = z.discriminatedUnion('action', [
  operation.extend({ action: z.literal('apply'), ...selection }),
  active.extend({ action: z.literal('switch'), ...selection }),
  active.extend({ action: z.literal('stop') }),
  active.extend({
    action: z.literal('advance'),
    stageId: z.string().min(1),
    handoffNote: z.string().max(8192).optional()
  })
])

/** Never pass the scope token, saved launch requests or private evidence through the dashboard. */
function stageSummary(run: PipelineRunRecord) {
  return {
    runId: run.runId,
    pipelineId: run.pipelineId,
    pipelineName: run.pipelineName,
    status: run.status,
    revision: run.revision,
    currentStageId: run.currentStageId,
    stages: run.definition.stages.map(({ id, name, gate, interactive }) => {
      const state = run.stages[id]!
      const current = id === run.currentStageId
      return {
        id,
        name,
        interactive,
        gate: gate.kind === 'evidence' ? gate.check : gate.kind,
        status: state.status,
        round: state.round,
        attempts: state.attempts,
        handoffNote: state.handoffNote
          ? redactDiagnostic(state.handoffNote).slice(0, current ? 2000 : 512)
          : null,
        outputs: Object.fromEntries(
          Object.entries(state.outputs).map(([key, path]) => [key, redactDiagnostic(path)])
        ),
        sessions: state.sessions
          .filter((session) => !session.endedAt || current)
          .slice(-32)
          .map(({ sessionId, role, endedAt }) => ({ sessionId, role, endedAt })),
        pendingDecisions: state.decisions
          .filter((entry) => entry.state === 'pending')
          .map(({ decisionId }) => decisionId),
        checks: state.gateResults
          .slice(current ? -6 : -1)
          .map((check) =>
            `${check.check}: ${check.outcome} ${redactDiagnostic(check.diagnostic).slice(0, 256)}`.trim()
          )
      }
    })
  }
}

async function workstreamControl(
  context: Context,
  opened: OpenedPluginContext,
  projectKey: string,
  raw: unknown
) {
  const input = control.parse(raw)
  const coordinators = buildRuntimeCoordinators(context, opened)
  const { engine } = coordinators
  if (input.action === 'apply') {
    await engine.apply(projectKey, { ...input, requireCoordinator: true })
    return { ok: true }
  }
  if (input.action === 'switch') {
    await engine.switchPipeline(projectKey, { ...input, requireCoordinator: true })
    return { ok: true }
  }
  await syncScopeEventsBeforeAnswer(context, opened, projectKey)
  const run = opened.runs.getActiveRunByScope(projectKey, input.scopeId)
  if (!run || run.oneOff || run.runId !== input.runId || run.revision !== input.expectedRevision) {
    throw new Error('stale_run_revision')
  }
  if (input.action === 'stop') {
    await engine.stopRun(projectKey, input.runId, 'stopped', input.expectedRevision)
    return { ok: true }
  }
  const result = await advanceStageFromRequest(opened.runs, coordinators, projectKey, input, true)
  return {
    ok: result.outcome === 'passed' || result.outcome === 'needs-approval',
    message: result.message ?? result.outcome
  }
}

export function registerWorkstreamPanel(
  registry: Registry,
  open: (context: Context) => Promise<OpenedPluginContext>
) {
  for (const name of ['workstream.catalog', 'workstream.detail', 'workstream.control']) {
    registry.command(`provide.${name}`, async (context, input) => {
      const caller = context.invocation
      const projectKey = caller?.projectKeys[0]
      if (
        !projectKey ||
        caller?.kind !== 'plugin' ||
        caller.subject !== 'quirky.workstreams' ||
        !caller.authority ||
        caller.projectKeys.length !== 1 ||
        !(await context.requests.verify({
          consumer: caller.subject,
          projectKey,
          name,
          version: 1,
          authority: caller.authority
        }))
      ) {
        throw new Error('scope_denied')
      }
      const opened = await open(context)
      try {
        if (!opened.approved.has(projectKey)) {
          throw new Error('scope_denied')
        }
        if (name === 'workstream.catalog') {
          return {
            definitions: opened.library
              .list(projectKey)
              .flatMap(({ id, name, valid, defaultFor, definition }) =>
                valid && definition
                  ? [
                      {
                        id,
                        name,
                        defaultFor,
                        stages: definition.stages.map(({ id, name, inputs }) => ({
                          id,
                          name,
                          inputs
                        }))
                      }
                    ]
                  : []
              )
          }
        }
        if (name === 'workstream.detail') {
          const { scopeId } = target.parse(input)
          const run = opened.runs.getActiveRunByScope(projectKey, scopeId)
          return { run: run && !run.oneOff ? stageSummary(run) : null }
        }
        return await workstreamControl(context, opened, projectKey, input)
      } finally {
        opened.db.close()
      }
    })
  }
}
