import {
  buildOverview,
  runDurationMs,
  runPurpose
} from '../../../plugins/evaluations/src/overview/run-overview'
import type { ObservedRun } from '../../../plugins/evaluations/src/store/run-observations'
import type { StoryEnvironment } from '../environment'
import { createEvaluationCaseCommands, evaluationDecisionDestinations } from './Evaluations-cases'
import {
  deliveredAt,
  deliveryReport,
  deliveryStates,
  issue,
  issueDetail,
  loop,
  loopComparison,
  loopHistory,
  objection,
  rule,
  task,
  taskDetail,
  verificationReport,
  work
} from './Evaluations-results'
import {
  emptyTotals,
  fail,
  finishedMs,
  inputSchema,
  now,
  ok,
  run,
  stage,
  startedMs,
  unavailable,
  type CommandOutcome
} from './Evaluations-samples'

export { evaluationRunId } from './Evaluations-samples'

export type EvaluationScenario =
  | 'ready'
  | 'empty'
  | 'no-projects'
  | 'busy'
  | 'retry'
  | 'denied'
  | 'read-only'
  | 'provider-unavailable'
  | 'paused'
  | 'vault-key-lost'
  | 'selection-disabled'

const finding = {
  id: 'artifact-check-timing',
  patternId: 'Artifact verification after packaging',
  isConfirmed: false,
  taskClass: 'review',
  risk: 'low',
  tasks: { present: 4, absent: 3, unknown: 1 },
  outcomes: {
    present: { succeeded: 2, failed: 2, unknown: 0 },
    absent: { succeeded: 3, failed: 0, unknown: 0 }
  },
  confounders: [],
  reasons: [],
  supporting: { count: 1, runIds: [run.runId] },
  contrary: { count: 0, runIds: [] }
}
const proposal = {
  id: 'proposal-artifacts',
  title: 'Check the artifact manifest before packaging',
  isByAgent: true,
  status: 'draft',
  createdAt: startedMs
}

const proposalDetail = {
  ...proposal,
  revision: 1,
  change: {
    kind: 'product-code',
    body: 'Validate the manifest against the selected artifacts before writing the package.'
  },
  hypothesis: {
    statement: 'Moving the check earlier should reduce rework after packaging.',
    minimumEffect: 0.1,
    falsifiers: ['Incorrect manifests still reach packaging.']
  },
  pipeline: run.definition,
  cohort: { taskClass: 'review', risk: 'low' },
  spendLimitMicros: 0,
  verdicts: [],
  work: [],
  history: [{ type: 'drafted', at: startedMs }],
  rejectionConditions: [],
  negativeCases: [],
  rollbackTriggers: []
}

export const evaluationDestinations = {
  loop: `loop:${loop.loopId}`,
  objection: `objection:${objection.key}`,
  ...evaluationDecisionDestinations
}

export function createEvaluationsData(environment: StoryEnvironment, scenario: EvaluationScenario) {
  const folder = environment.workspace === 'folder'
  const projectKey = folder ? 'folder:release-workshop' : 'project:release-workshop'
  const readOnly = scenario === 'read-only' || environment.connection === 'remote'
  const empty = scenario === 'empty' || environment.data === 'empty'
  const projectLabel = folder ? 'Release workshop folder' : 'Release workshop'
  const runs: ObservedRun[] = empty
    ? []
    : [
        run,
        {
          ...run,
          runId: 'run-1041',
          startedMs: startedMs - 240_000,
          startedAt: new Date(startedMs - 240_000).toISOString(),
          status: 'running',
          finishedAt: null,
          finishedMs: null,
          pipelineId: 'smoke',
          pipelineName: 'Smoke tests',
          cost: { currency: null, micros: null, quality: 'unavailable' },
          detailState: 'pending',
          detailRevision: null,
          interventions: null
        },
        {
          ...run,
          runId: 'run-1040',
          startedMs: startedMs - 480_000,
          startedAt: new Date(startedMs - 480_000).toISOString(),
          status: 'stopped',
          pipelineId: 'smoke',
          pipelineName: 'Smoke tests',
          purpose: null
        }
      ]
  if (!empty && environment.data === 'overloaded') {
    for (let index = 1; index <= 30; index += 1) {
      const earlier = index * 60_000
      runs.push({
        ...run,
        runId: `run-history-${index}`,
        startedMs: startedMs - 480_000 - earlier,
        startedAt: new Date(startedMs - 480_000 - earlier).toISOString()
      })
    }
  }
  let observing = scenario !== 'paused'
  let failedRead = scenario === 'retry'
  let following = true
  let weekly = false
  let tracking = !empty
  const caseCommand = createEvaluationCaseCommands(
    empty,
    readOnly,
    scenario === 'vault-key-lost' || scenario === 'selection-disabled' ? scenario : null
  )
  let rules: { version: number; rule: Record<string, unknown>; by: string; at: number }[] = empty
    ? []
    : [{ version: 1, rule, by: 'Desktop app', at: startedMs }]

  async function invoke(id: string, raw: unknown): Promise<CommandOutcome> {
    if (id === 'panel.projects') {
      if (scenario === 'busy') {
        // The startup story intentionally holds the first worker response.
        return new Promise(() => {})
      }
      return ok({
        projects: scenario === 'no-projects' ? [] : [{ key: projectKey, label: projectLabel }],
        canManage: !readOnly
      })
    }
    const input = inputSchema.parse(raw)
    if (input.projectKey !== projectKey || scenario === 'denied') {
      return fail('scope_denied')
    }
    if (
      environment.connection === 'offline' ||
      environment.connection === 'reconnecting' ||
      environment.data === 'error'
    ) {
      return fail('The evaluation store is not available.')
    }
    const observation = {
      observing,
      provider: scenario === 'provider-unavailable' ? 'not_enabled' : 'ok',
      syncedAt: runs.length ? now : null,
      listing: false,
      unresolvedRuns: 0
    }
    switch (id) {
      case 'panel.read': {
        if (failedRead) {
          failedRead = false
          return fail('The first read did not finish.')
        }
        if (input.view === 'run') {
          const chosen = runs.find(({ runId }) => runId === input.runId)
          return ok({
            observation,
            run: chosen
              ? {
                  ...chosen,
                  purpose: runPurpose(chosen.purpose),
                  durationMs: runDurationMs(chosen)
                }
              : null,
            stages: chosen?.detailState === 'loaded' ? [stage] : [],
            parentObserved: false,
            childRunIds: []
          })
        }
        return ok({
          observation,
          ...buildOverview(runs, input.filter ?? {}, now, input.limit ?? 25),
          outcomes: { report: null }
        })
      }
      case 'panel.sync':
        return ok({ state: 'ok', complete: true })
      case 'panel.action': {
        if (readOnly) {
          return fail('scope_denied')
        }
        if (input.action === 'delete') {
          runs.length = 0
        } else {
          observing = input.action === 'resume'
        }
        return ok({ ok: true })
      }
      case 'drift.read':
        return ok({
          counts: {
            asOfMs: now,
            complete: true,
            rules: 1,
            true: 2,
            disputed: 0,
            missed: 1,
            unknown: 0
          }
        })
      case 'outcomes.read': {
        if (input.view === 'verification') {
          const inPeriod =
            (input.from == null || finishedMs >= input.from) &&
            (input.to == null || finishedMs < input.to)
          const inScope =
            !empty &&
            inPeriod &&
            (!input.taskClass || input.taskClass === 'review') &&
            (!input.risk || input.risk === 'low')
          const objections =
            inScope && (!input.state || input.state === objection.state) ? [objection] : []
          return ok({
            tracking: { on: tracking },
            revisions: [],
            report: inScope ? verificationReport : null,
            objections,
            matching: objections.length,
            offset: 0,
            pageSize: 25
          })
        }
        if (input.view === 'objection' && input.recordKey === objection.key && !empty) {
          return ok({
            objection: {
              ...objection,
              looks: [
                {
                  key: 'manifest-check',
                  at: finishedMs,
                  runId: run.runId,
                  stageId: objection.stageId,
                  input: null
                }
              ]
            },
            text: {
              expected: 'The archive contains exactly the files listed in the manifest.',
              observed: 'The archive still includes a stale checksum file.'
            },
            canManage: !readOnly,
            defect: null,
            statements: [],
            otherDefects: []
          })
        }
        if (input.view === 'issue' && input.issueKey === issueDetail.key && !empty) {
          return ok({
            issue: issueDetail,
            canManage: !readOnly,
            checkpoints: [],
            records: [],
            earlierRecords: 0,
            links: [],
            charges: []
          })
        }
        if (input.view !== 'report') {
          return fail(unavailable)
        }
        const inPeriod =
          (input.from == null || deliveredAt >= input.from) &&
          (input.to == null || deliveredAt < input.to)
        const visible =
          !empty && inPeriod && (!input.state || input.state === 'confirmed') ? [issue] : []
        return ok({
          canManage: !readOnly,
          tracking: { on: tracking, runRecords: 'ok', issueRecords: 'ok' },
          rules,
          report: empty ? null : deliveryReport,
          issues: visible,
          matching: visible.length,
          offset: 0,
          pageSize: 25,
          unsettled: [],
          unlinkedRuns: [],
          unsettledCount: 0,
          unlinkedCount: 0
        })
      }
      case 'loops.read': {
        if (input.view === 'loop' && input.loopId === loop.loopId && !readOnly && !empty) {
          return ok({ ...loop, issueKey: issue.key, hasIssuePage: true, details: null, links: [] })
        }
        if (input.view !== 'list') {
          return fail(unavailable)
        }
        const counts = {
          loops: empty ? 0 : 1,
          outcomes: empty ? { ...deliveryStates, confirmed: 0 } : deliveryStates
        }
        return ok(
          readOnly
            ? { counts, history: loopHistory }
            : {
                counts,
                history: loopHistory,
                loops: empty ? [] : [loop],
                comparison: loopComparison,
                isObserving: observing,
                hasRule: rules.length > 0,
                offset: 0,
                pageSize: 25
              }
        )
      }
      case 'loops.act':
        return !readOnly && input.action === 'read-now' ? ok({ ok: true }) : fail(unavailable)
      case 'outcomes.act':
        if (readOnly) {
          return fail('scope_denied')
        }
        if (input.action === 'rule' && input.rule) {
          rules = [
            { version: (rules[0]?.version ?? 0) + 1, rule: input.rule, by: 'Desktop app', at: now },
            ...rules
          ]
          tracking = true
        } else if (input.action === 'track') {
          tracking = input.on ?? false
        } else {
          return fail(unavailable)
        }
        return ok({ ok: true })
      case 'workEvidence.read': {
        if (input.view === 'task' && input.taskId === task.id && !empty) {
          return ok({ task: taskDetail })
        }
        if (input.view !== 'report') {
          return fail(unavailable)
        }
        const tasks = !empty && (!input.state || input.state === 'verified') ? [task] : []
        return ok({
          work: empty
            ? {
                ...work,
                tasks: 0,
                states: { verified: 0, failed: 0, unknown: 0 },
                firstPass: { passed: 0, failed: 0, unknown: 0 },
                escaped: { found: 0, known: 0, unknown: 0 },
                perVerified: { state: 'no-success' },
                cost: emptyTotals,
                time: { medianMs: null, measured: 0, verified: 0 },
                people: { counted: 0, attended: 0, missing: 0, minutes: null },
                attempts: {
                  total: 0,
                  verified: 0,
                  failed: 0,
                  unknown: 0,
                  replaced: 0,
                  cost: emptyTotals
                }
              }
            : work,
          tasks,
          matching: tasks.length,
          offset: 0,
          pageSize: 25,
          traces: [],
          benchmarks: [],
          tracksDelivery: tracking,
          apart: { chats: 0, runs: 0 },
          associations: { configurations: [], corrections: [], configurationCount: 0 },
          source: {
            following,
            completedAt: empty ? null : now,
            state: 'ok',
            withheld: 0,
            unreadable: 0,
            removed: 0
          },
          isObserving: observing,
          canManage: !readOnly
        })
      }
      case 'workEvidence.act':
        if (readOnly || input.action !== 'follow') {
          return fail(unavailable)
        }
        following = input.on ?? false
        return ok({ outcome: 'nothing' })
      case 'proposals.read':
        if (input.view === 'findings') {
          return ok(
            readOnly
              ? {
                  canManage: false,
                  findings: empty ? 0 : 1,
                  confirmed: 0,
                  proposals: empty ? 0 : 1
                }
              : {
                  canManage: true,
                  hasRule: rules.length > 0,
                  findings: empty ? [] : [finding],
                  families: [],
                  notLookedFor: [],
                  isWeekly: weekly,
                  isRunning: false,
                  last: empty ? null : { finishedAt: now, window: { from: startedMs, to: now } }
                }
          )
        }
        if (input.view === 'proposal' && input.proposalId === proposal.id && !empty && !readOnly) {
          return ok(proposalDetail)
        }
        return input.view === 'list'
          ? ok({ proposals: empty ? [] : [proposal] })
          : fail(unavailable)
      case 'proposals.act':
        if (readOnly || input.action !== 'schedule') {
          return fail(unavailable)
        }
        weekly = input.on ?? false
        return ok({ ok: true })
      default:
        return caseCommand(id, input) ?? fail(unavailable)
    }
  }

  return { projectKey, invoke }
}
