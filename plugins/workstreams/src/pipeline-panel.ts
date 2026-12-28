import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'

/**
 * Workstreams-side client for the Pipelines plugin's `workstream.*` requests.
 *
 * Pipelines owns definitions, runs, gates and stage launches. Workstreams only
 * asks it for a catalog, a run detail and a control outcome, and shows the
 * answers in its own panel. Nothing here reads or writes a pipeline run.
 */

export const PIPELINES_PROVIDER = 'quirky.pipelines'

const stageInputSchema = z.object({ stageId: z.string(), output: z.string() })

export const pipelineCatalogDefinitionSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  defaultFor: z.array(z.string()).default([]),
  stages: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string(),
        inputs: z.array(stageInputSchema).default([])
      })
    )
    .default([])
})

export const pipelineCatalogSchema = z.object({
  definitions: z.array(pipelineCatalogDefinitionSchema).default([])
})

export const pipelineStageSessionSchema = z.object({
  sessionId: z.string(),
  role: z.string(),
  endedAt: z.string().nullable()
})

export const pipelineRunStageSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  gate: z.string(),
  round: z.number(),
  attempts: z.number(),
  handoffNote: z.string().nullable(),
  sessions: z.array(pipelineStageSessionSchema).default([]),
  interactive: z.boolean().default(false),
  outputs: z.record(z.string(), z.string()).default({}),
  pendingDecisions: z.array(z.string()).default([]),
  checks: z.array(z.string()).default([])
})

export const pipelineRunSchema = z.object({
  runId: z.string(),
  pipelineId: z.string(),
  pipelineName: z.string(),
  status: z.string(),
  revision: z.number(),
  currentStageId: z.string().nullable(),
  stages: z.array(pipelineRunStageSchema).default([])
})

export const pipelineDetailSchema = z.object({ run: pipelineRunSchema.nullable() })

export const pipelineControlResultSchema = z.object({
  ok: z.boolean(),
  message: z.string().optional()
})

export type PipelineCatalogDefinition = z.infer<typeof pipelineCatalogDefinitionSchema>
export type PipelineRun = z.infer<typeof pipelineRunSchema>
export type PipelineRunStage = z.infer<typeof pipelineRunStageSchema>
export type PipelineControlInput = {
  scopeId: string
  action: 'apply' | 'switch' | 'stop' | 'advance'
  operationId: string
  pipelineId?: string
  startStageId?: string
  runId?: string
  expectedRevision?: number
  stageId?: string
  handoffNote?: string
}

function stripUndefined(input: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined) {
      out[k] = v
    }
  }
  return out
}

type SendResult = { available: true; result: unknown } | { available: false; reason?: string }

async function sendPipeline(
  context: Context,
  projectKey: string,
  name: string,
  input: Record<string, unknown>
) {
  const send = context.requests?.send
  if (typeof send !== 'function') {
    return { available: false as const, reason: 'not_enabled' }
  }
  let answer: SendResult | null = null
  try {
    answer = await send({
      pluginKey: PIPELINES_PROVIDER,
      projectKey,
      name,
      version: 1,
      input: stripUndefined(input)
    })
  } catch (error) {
    const denied = error instanceof Error ? error.message === 'scope_denied' : false
    if (denied) {
      return { available: false as const, reason: 'not_enabled' }
    }
    return null
  }
  return answer
}

export async function readPipelineCatalog(context: Context, projectKey: string) {
  const answer = await sendPipeline(context, projectKey, 'workstream.catalog', {})
  if (!answer) {
    return { available: false, definitions: [] }
  }
  if (!answer.available) {
    return { available: false, definitions: [] }
  }
  const parsed = pipelineCatalogSchema.safeParse(answer.result)
  if (!parsed.success) {
    return { available: false, definitions: [] }
  }
  return { available: true, definitions: parsed.data.definitions }
}

export async function readPipelineDetail(context: Context, projectKey: string, scopeId: string) {
  const answer = await sendPipeline(context, projectKey, 'workstream.detail', { scopeId })
  if (!answer) {
    return { available: false, run: null }
  }
  if (!answer.available) {
    return { available: false, run: null }
  }
  const parsed = pipelineDetailSchema.safeParse(answer.result)
  if (!parsed.success) {
    return { available: false, run: null }
  }
  return { available: true, run: parsed.data.run }
}

export async function controlPipeline(
  context: Context,
  projectKey: string,
  input: PipelineControlInput
) {
  const answer = await sendPipeline(context, projectKey, 'workstream.control', { ...input })
  if (!answer) {
    return {
      ok: false,
      message:
        'Pipelines could not be reached, so the outcome is unknown. Refresh and check the run before retrying.'
    }
  }
  if (!answer.available) {
    return { ok: false, message: 'Pipelines is unavailable for this project. Nothing was changed.' }
  }
  const parsed = pipelineControlResultSchema.safeParse(answer.result)
  if (!parsed.success) {
    return { ok: false, message: 'Pipelines gave an unreadable answer. Refresh and check the run.' }
  }
  return parsed.data
}

/** A paired device reads stage names and notes, but not host output paths. */
export function pipelineRunForCaller(kind: string, run: PipelineRun | null) {
  if (!run) {
    return null
  }
  if (kind !== 'paired-device') {
    return run
  }
  return {
    ...run,
    stages: run.stages.map(function (stage) {
      const outputs: Record<string, string> = {}
      for (const key of Object.keys(stage.outputs)) {
        outputs[key] = ''
      }
      return { ...stage, outputs }
    })
  }
}

export type WaitOptions = {
  timeoutMs: number
  intervalMs?: number
  sleep?(ms: number): unknown
}

function defaultSleep(ms: number) {
  const r = Promise.withResolvers()
  setTimeout(r.resolve, ms)
  return r.promise
}

/** Polls until ready or the deadline passes. Never waits past timeoutMs. */
export async function waitUntil(ready: () => unknown, options: WaitOptions) {
  const intervalMs = options.intervalMs ?? 200
  const sleep = options.sleep ?? defaultSleep
  const deadline = Date.now() + options.timeoutMs
  for (;;) {
    if (await ready()) {
      return true
    }
    const remaining = deadline - Date.now()
    if (Math.sign(remaining) !== 1) {
      return false
    }
    await sleep(Math.min(intervalMs, remaining))
  }
}
