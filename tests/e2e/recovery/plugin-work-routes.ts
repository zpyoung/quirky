import { z } from 'zod'
import { hotBugs } from '../../../plugins/issues/src/workflows/workflow-engine-fixtures'
import { serializeWorkflow } from '../../../plugins/issues/src/workflows/workflow-yaml'
import { decisionCorrelationId } from '../../../plugins/workstreams/src/domain/workstream-decision-dispatch'
import {
  FOLDER_PROJECT,
  GIT_PROJECT,
  GIT_WORKTREE,
  PAIRED_DEVICE,
  type PluginRecoveryHost
} from './plugin-recovery-host'
import { SCHEDULED_PLUGINS } from './plugin-worker-bundles'
import { readRuns, readWorkstreams } from './work-counters'
import type { PluginCaller } from '../../../src/shared/plugins/plugin-host-protocol'

export const PIPELINE = 'recovery-check'

const issueRun = z.object({
  id: z.string(),
  state: z.string(),
  needsAttention: z.string().nullable(),
  offer: z.object({ id: z.string(), status: z.string() }).nullable()
})
const issueRuns = z.object({
  ok: z.literal(true),
  value: z.object({ runs: z.array(issueRun) })
})
const issueRunDetail = z.object({
  ok: z.literal(true),
  value: z.object({
    run: z.object({ steps: z.array(z.object({ stepId: z.string(), state: z.string() })) })
  })
})
const accepted = z.object({ ok: z.literal(true) })

/** Both starters open on an owner gate; `blank` has no other stage, `feature` moves to Tech spec. */
export async function createPipeline(
  host: PluginRecoveryHost,
  projectKey: string,
  starter: 'blank' | 'feature' = 'blank'
): Promise<void> {
  await host.invoke('pipelines', 'panel.action', {
    projectKey,
    action: 'definition.create',
    payload: { id: PIPELINE, name: 'Recovery check', starter }
  })
}

/** Files a bug that a saved workflow matches, then lets the Issues job offer the start. */
export async function offerIssueWork(
  host: PluginRecoveryHost,
  projectKey: string,
  step:
    | { action: 'worktree_run' | 'new_workstream'; repo?: string; base?: string }
    | { action: 'feed_workstream'; workstream: string }
): Promise<{ offerId: string }> {
  const target = { project: projectKey }
  const yaml = serializeWorkflow(
    hotBugs({
      steps: {
        fix: {
          type: 'action',
          done: 'end',
          failed: 'end',
          ...(step.action === 'worktree_run' ? { ...step, pipeline: PIPELINE } : step)
        }
      }
    })
  )
  accepted.parse(await host.invoke('issues', 'workflow.save', { target, yaml }))
  accepted.parse(
    await host.invoke('issues', 'workflow.setEnabled', {
      target,
      workflow: 'hot-bugs',
      enabled: true
    })
  )
  accepted.parse(
    await host.invoke('issues', 'create', {
      target,
      kind: 'bug',
      priority: 'high',
      status: 'todo',
      title: 'Selection lost after reconnect'
    })
  )
  await runIssuesJob(host)
  const { run } = await readIssueRun(host, projectKey)
  if (run.offer?.status !== 'open') {
    throw new Error(`Expected an open offer, got ${JSON.stringify(run)}`)
  }
  return { offerId: run.offer.id }
}

export async function approveIssueWork(host: PluginRecoveryHost, offerId: string): Promise<void> {
  accepted.parse(await host.invoke('issues', 'workflow.runs.approve', { offerId }))
}

/** One pass over every granted project; the job visits one project each time it runs. */
export async function runIssuesJob(host: PluginRecoveryHost): Promise<void> {
  for (let pass = 0; pass < 2; pass += 1) {
    if (!(await host.runJob('issues'))) {
      throw new Error('The Issues job was not due')
    }
    host.advance(11_000)
  }
}

/** Lets every plugin's background job run twice, so anything that resends on its own can. */
export async function runBackgroundWork(host: PluginRecoveryHost): Promise<void> {
  for (let pass = 0; pass < 2; pass += 1) {
    host.advance(61_000)
    for (const name of SCHEDULED_PLUGINS) {
      if (!(await host.runJob(name))) {
        throw new Error(`The ${name} job was not due`)
      }
    }
  }
}

export async function readIssueRun(host: PluginRecoveryHost, projectKey: string) {
  const { value } = issueRuns.parse(
    await host.invoke('issues', 'workflow.runs.list', { target: { project: projectKey } })
  )
  const [run] = value.runs
  if (!run || value.runs.length !== 1) {
    throw new Error(`Expected one workflow run, got ${value.runs.length}`)
  }
  const detail = issueRunDetail.parse(
    await host.invoke('issues', 'workflow.runs.get', { runId: run.id })
  )
  return { run, step: detail.value.run.steps[0]?.state ?? 'missing' }
}

/** One place a one-off can run, and who asks for it. */
export type WorkTarget = {
  name: 'local folder' | 'local worktree' | 'simulated remote owner'
  projectKey: string
  workspaceId: string
  caller: PluginCaller
}

const CLI: PluginCaller = { kind: 'local-cli', subject: 'cli' }

export const LOCAL_FOLDER: WorkTarget = {
  name: 'local folder',
  projectKey: FOLDER_PROJECT,
  workspaceId: FOLDER_PROJECT,
  caller: CLI
}
export const LOCAL_WORKTREE: WorkTarget = {
  name: 'local worktree',
  projectKey: GIT_PROJECT,
  workspaceId: `worktree:${GIT_WORKTREE}`,
  caller: CLI
}
/** The host under test is the remote one; a paired client asks it to work. */
export const REMOTE_OWNER: WorkTarget = {
  ...LOCAL_WORKTREE,
  name: 'simulated remote owner',
  caller: { kind: 'paired-device', subject: PAIRED_DEVICE }
}
export const WORK_TARGETS = [LOCAL_FOLDER, LOCAL_WORKTREE, REMOTE_OWNER] as const

const oneOffStart = z.object({
  ok: z.literal(true),
  value: z.looseObject({ status: z.string(), code: z.string().optional() })
})

/** Starts a one-off through the installed tool. Pipelines then starts its first stage's agent. */
export async function startOneOff(
  host: PluginRecoveryHost,
  target: WorkTarget,
  operationId: string,
  hostId?: string
) {
  const { value } = oneOffStart.parse(
    await host.invoke(
      'pipelines',
      'tools.dispatch',
      {
        method: 'call',
        projectKey: target.projectKey,
        name: 'one_off_start',
        input: {
          operationId,
          workspaceId: target.workspaceId,
          ...(hostId ? { hostId } : {}),
          pipelineId: PIPELINE,
          goal: 'Check recovery'
        }
      },
      target.caller
    )
  )
  return value
}

/** Calls a Workstreams tool, as the CLI unless told otherwise. */
export function callWorkstreams(
  host: PluginRecoveryHost,
  projectKey: string,
  name: string,
  input: unknown,
  caller = CLI
): Promise<unknown> {
  return host.invoke(
    'workstreams',
    'tools.dispatch',
    { method: 'call', projectKey, name, input },
    caller
  )
}

/** Creation answers before its orchestrator starts, so wait for the saved outcome. */
export async function orchestratorSaved(
  host: PluginRecoveryHost,
  projectKey: string
): Promise<void> {
  const deadline = performance.now() + 10_000
  while (readWorkstreams(host, projectKey)[0]?.revision === 1) {
    if (performance.now() > deadline) {
      throw new Error('The orchestrator outcome was never saved')
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
}

export function onlyRun(host: PluginRecoveryHost, projectKey: string) {
  const [run, extra] = readRuns(host, projectKey)
  if (!run || extra) {
    throw new Error('Expected one Pipeline run')
  }
  return run
}

/** The launch ID the stage's agent was given in its brief, once that launch is bound. */
export function boundLaunch(
  host: PluginRecoveryHost,
  projectKey: string,
  runId: string,
  stageId: string
): string | undefined {
  const run = readRuns(host, projectKey).find((entry) => entry.runId === runId)
  return run?.stages[stageId]?.sessions.at(-1)?.launchOperationId
}

/** Calls `stage_advance` as the stage's agent does. */
export function advanceStage(
  host: PluginRecoveryHost,
  target: WorkTarget,
  runId: string,
  stageId: string
): Promise<unknown> {
  const launch = boundLaunch(host, target.projectKey, runId, stageId)
  return host.invoke(
    'pipelines',
    'tools.dispatch',
    {
      method: 'call',
      projectKey: target.projectKey,
      name: 'stage_advance',
      input: { runId, stageId, ...(launch ? { launch } : {}) }
    },
    target.caller
  )
}

/** What the newest agent, or an earlier one, sends with the IDs that its own brief gave it. */
export function reportFromBrief(
  host: PluginRecoveryHost,
  { projectKey, caller }: WorkTarget,
  name: 'stage_advance' | 'stage_verdict',
  report: object = {},
  agent = host.agents.started.length - 1
): Promise<unknown> {
  const named = (id: string) =>
    new RegExp(`"${id}":"([^"]+)"`).exec(host.agents.started[agent]?.prompt ?? '')?.[1]
  const { runId, currentStageId: stageId } = onlyRun(host, projectKey)
  const input = { runId, stageId, launch: named('launch'), handoffId: named('handoffId') }
  return host.invoke(
    'pipelines',
    'tools.dispatch',
    { method: 'call', projectKey, name, input: { ...input, ...report } },
    caller
  )
}

/** A one-off run waiting on its first stage's owner card. */
export async function gatedOneOff(
  host: PluginRecoveryHost,
  target: WorkTarget = LOCAL_WORKTREE,
  starter: 'blank' | 'feature' = 'blank'
) {
  const stageId = starter === 'blank' ? 'work' : 'discovery'
  await createPipeline(host, target.projectKey, starter)
  await startOneOff(host, target, `start-${target.name}`)
  await advanceStage(host, target, onlyRun(host, target.projectKey).runId, stageId)
  const run = onlyRun(host, target.projectKey)
  if (run.stages[stageId]?.status !== 'waiting-on-you') {
    throw new Error(`Expected the gate to wait, got ${JSON.stringify(run.stages[stageId])}`)
  }
  return run
}

/** The named Workstream, or the project's only one. */
export function onlyWorkstream(host: PluginRecoveryHost, projectKey: string, scopeId?: string) {
  const [workstream, extra] = readWorkstreams(host, projectKey).filter(
    (entry) => scopeId === undefined || entry.id === scopeId
  )
  if (!workstream || extra) {
    throw new Error('Expected one Workstream')
  }
  return workstream
}

export function onlyDecision(host: PluginRecoveryHost, projectKey: string, scopeId?: string) {
  const [decision, extra] = onlyWorkstream(host, projectKey, scopeId).decisions
  if (!decision || extra) {
    throw new Error('Expected one decision')
  }
  return decision
}

/** The Needs you card that currently shows the only question. */
export function onlyCard(host: PluginRecoveryHost, projectKey: string, scopeId?: string): string {
  return host.questionCard(
    projectKey,
    decisionCorrelationId(onlyDecision(host, projectKey, scopeId))
  )
}

/** Answers the only question on its current card, through `needsYou.answer`. */
export function answerOnlyDecision(
  host: PluginRecoveryHost,
  projectKey: string,
  optionId: string,
  scopeId?: string
): Promise<unknown> {
  return host.answer(onlyCard(host, projectKey, scopeId), optionId)
}
