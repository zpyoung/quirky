import { z } from 'zod'
import { PipelineEngine } from '../../../plugins/pipelines/src/engine/pipeline-engine'
import { PipelineRunStore } from '../../../plugins/pipelines/src/engine/run-store'
import { createRequestScopePort } from '../../../plugins/pipelines/src/engine/scope-port'
import { DefinitionLibrary } from '../../../plugins/pipelines/src/library/definition-library'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'
import { hotBugs } from '../../../plugins/issues/src/workflows/workflow-engine-fixtures'
import { serializeWorkflow } from '../../../plugins/issues/src/workflows/workflow-yaml'
import { responseSchema } from '../../../src/shared/plugins/plugin-workflows'
import {
  FOLDER_PROJECT,
  GIT_PROJECT,
  GIT_WORKTREE,
  PAIRED_DEVICE,
  PLUGINS,
  type PluginRecoveryHost
} from './plugin-recovery-host'
import type { PluginCaller } from '../../../src/shared/plugins/plugin-host-protocol'
import { readRuns } from './work-counters'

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

/** A one-stage pipeline with an owner gate, so nothing ends or advances on its own. */
export async function createPipeline(host: PluginRecoveryHost, projectKey: string): Promise<void> {
  await host.invoke('pipelines', 'panel.action', {
    projectKey,
    action: 'definition.create',
    payload: { id: PIPELINE, name: 'Recovery check', starter: 'blank' }
  })
}

/** Files a bug that a saved workflow matches, then lets the Issues job offer the start. */
export async function offerIssueWork(
  host: PluginRecoveryHost,
  projectKey: string,
  step: { action: 'worktree_run' | 'new_workstream'; repo?: string; base?: string }
): Promise<{ offerId: string }> {
  const target = { project: projectKey }
  const yaml = serializeWorkflow(
    hotBugs({
      steps: { fix: { type: 'action', pipeline: PIPELINE, done: 'end', failed: 'end', ...step } }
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
    for (const name of PLUGINS) {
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

/** A person starts a one-off from the pipeline library, through the installed tool. */
export async function startOneOffByHand(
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

/**
 * Asks for the first stage's worker the way a coordinator must. No worker command calls
 * `launchStageWorker` yet, so the test process runs the real engine on the plugin's own database
 * and sends through the plugin's own host binding.
 */
export async function launchStageWorker(
  host: PluginRecoveryHost,
  projectKey: string,
  operationId: string
): Promise<{ status: string }> {
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  try {
    const send = host.bind('pipelines')
    const engine = new PipelineEngine({
      runs: new PipelineRunStore(db),
      library: new DefinitionLibrary(db),
      scope: createRequestScopePort({
        requests: {
          verify: async () => false,
          send: async (request) => {
            const response = responseSchema.parse(await send('requests.send', request))
            return response.available
              ? {
                  available: true,
                  result: z.record(z.string(), z.unknown()).parse(response.result)
                }
              : response
          }
        }
      }),
      gates: {
        readWorkspaceState: async () => ({ state: 'folder', activeSessions: 0 }),
        runSnapshot: async () => {
          throw new Error('No fixture runs a gate command')
        }
      }
    })
    const [run] = readRuns(host, projectKey)
    const memberKey = run ? await firstMember(send, projectKey, run.scopeId) : null
    if (!run || !memberKey) {
      throw new Error('No running one-off with a member')
    }
    return await engine.launchStageWorker(projectKey, {
      runId: run.runId,
      stageId: run.currentStageId ?? 'work',
      memberKey,
      role: 'work',
      operationId,
      enabledAgents: [{ agent: 'codex', isStructuredNativeChat: true }],
      skillAvailability: { existsOnHost: true, forAgent: () => ({ canLoad: true }) }
    })
  } finally {
    db.db.close()
  }
}

/** Calls a Workstreams tool as the CLI does. */
export function callWorkstreams(
  host: PluginRecoveryHost,
  projectKey: string,
  name: string,
  input: unknown
): Promise<unknown> {
  return host.invoke(
    'workstreams',
    'tools.dispatch',
    { method: 'call', projectKey, name, input },
    CLI
  )
}

async function firstMember(
  send: ReturnType<PluginRecoveryHost['bind']>,
  projectKey: string,
  scopeId: string
): Promise<string | null> {
  const response = responseSchema.parse(
    await send('requests.send', {
      pluginKey: 'quirky.workstreams',
      name: 'scope.get',
      version: 1,
      projectKey,
      input: { scopeId }
    })
  )
  const scope = z
    .object({ snapshot: z.object({ members: z.array(z.object({ memberKey: z.string() })) }) })
    .parse(response.available ? response.result : {})
  return scope.snapshot.members[0]?.memberKey ?? null
}
