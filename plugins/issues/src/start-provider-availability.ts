import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { IssuesError } from './issues-error'

type Route = readonly [name: string, version: number]

const ROUTE_REFUSALS: Record<string, string> = {
  not_enabled: 'Enable the provider on this host.',
  incompatible: 'Update Pipelines to start with the full issue instructions.',
  unavailable: 'Check project access and connection.',
  workstreams_required: 'Enable Workstreams on this host.'
}
const BLOCKED_DEFINITION = {
  invalid: 'This pipeline definition is invalid.',
  'needs-git': 'This pipeline needs a Git repository.'
}
// only what can refuse a start; the reply also lists every changed file.
const preflight = z.object({
  activeRunId: z.string().nullable(),
  pipelines: z.array(
    z.object({
      id: z.string(),
      digest: z.string(),
      blockedReason: z.enum(['invalid', 'needs-git']).nullable()
    })
  )
})
// a slow workspace is no definite answer, and the caller's own command has 30 seconds.
const PREFLIGHT_TIMEOUT_MS = 5_000

async function missingRoute(
  context: Context,
  projectKey: string,
  pluginKey: string,
  routes: readonly Route[]
): Promise<string | null> {
  try {
    for (const [name, version] of routes) {
      const response = await context.availability.check({ pluginKey, name, version, projectKey })
      if (!response.available) {
        return response.reason
      }
    }
    return null
  } catch {
    return 'unavailable'
  }
}

async function unavailablePipelines(context: Context, projectKey: string) {
  const reason = await missingRoute(context, projectKey, 'quirky.pipelines', [
    ['definitions.list', 1],
    ['runs.start', 2],
    ['operations.get', 2]
  ])
  if (reason) {
    return reason
  }
  // availability ignores dependencies, and an older Workstreams can still run a pipeline.
  const workstreams = await missingRoute(context, projectKey, 'quirky.workstreams', [
    ['work.create', 1]
  ])
  if (workstreams === 'not_enabled') {
    return 'workstreams_required'
  }
  // a missing project grant reads as unavailable, which enabling Workstreams can't fix.
  return workstreams === 'unavailable' ? workstreams : null
}

export async function startProviderOptions(context: Context, projectKey: string) {
  const [workstreams, pipelines] = await Promise.all([
    missingRoute(context, projectKey, 'quirky.workstreams', [
      ['work.create', 2],
      ['operations.get', 1]
    ]),
    unavailablePipelines(context, projectKey)
  ])
  return { workstreams, pipelines }
}

async function readPreflight(context: Context, projectKey: string, workspaceId: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('preflight_timeout')), PREFLIGHT_TIMEOUT_MS)
  })
  try {
    const response = await Promise.race([
      context.requests.send({
        pluginKey: 'quirky.pipelines',
        projectKey,
        version: 1,
        name: 'runs.preflight',
        input: { workspaceId }
      }),
      late
    ])
    return response.available ? preflight.parse(response.result) : null
  } catch {
    // no definite answer; the provider checks again at start.
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** The pipelines this workspace is known not to run. Empty when there is no definite answer. */
export async function blockedPipelines(context: Context, projectKey: string, workspaceId: string) {
  const answer = await readPreflight(context, projectKey, workspaceId)
  return (answer?.pipelines ?? []).flatMap((item) => (item.blockedReason ? [item.id] : []))
}

/** Refuses a pipeline start that is already known to fail, before anything is saved. */
export async function requirePipelineStart(
  context: Context,
  selection: {
    projectKey: string
    workspace: string
    definition: { id: string; digest: string }
  }
): Promise<void> {
  const { projectKey, workspace, definition } = selection
  const reason = await unavailablePipelines(context, projectKey)
  if (reason) {
    throw new IssuesError('unavailable', ROUTE_REFUSALS[reason] ?? reason, { reason })
  }
  const answer = await readPreflight(context, projectKey, workspace)
  if (!answer) {
    return
  }
  if (answer.activeRunId) {
    throw new IssuesError('conflict', 'This workspace already has an active Pipeline run.', {
      reason: 'active_run'
    })
  }
  const listed = answer.pipelines.find((pipeline) => pipeline.id === definition.id)
  if (!listed) {
    throw new IssuesError('conflict', 'This pipeline no longer exists.', {
      reason: 'definition_missing'
    })
  }
  if (listed.digest !== definition.digest) {
    throw new IssuesError('conflict', 'This pipeline changed. Choose it again.', {
      reason: 'definition_mismatch'
    })
  }
  if (listed.blockedReason) {
    throw new IssuesError('conflict', BLOCKED_DEFINITION[listed.blockedReason], {
      reason: listed.blockedReason
    })
  }
}
