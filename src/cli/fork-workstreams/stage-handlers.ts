import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { z } from 'zod'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/capability'
import {
  WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY,
  WORKSTREAM_PIPELINES_STAGE_KINDS_CAPABILITY
} from '../../shared/fork-workstreams/pipeline-capability'
import type {
  StageAdvanceResult,
  StageLaunchResult,
  WorkstreamStageShowResult,
  WorkstreamStageSkipRequestResult
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import {
  workstreamStageAdvanceParams,
  workstreamStageFixPacketsParams,
  workstreamStageHandoffParams,
  workstreamStageLaunchParams,
  workstreamStageLensRelaunchParams,
  workstreamStageLensReportParams,
  workstreamStageReworkParams,
  workstreamStageRulingsParams,
  workstreamStageShowParams,
  workstreamStageSkipRequestParams,
  workstreamStageTaskActionParams,
  workstreamStageTasksAmendParams,
  workstreamStageTasksSubmitParams,
  workstreamStageVerdictParams
} from '../../shared/fork-workstreams/workstream-rpc-contract'
import type { WorkstreamMutationResult } from '../../shared/fork-workstreams/workstream-types'
import type { RuntimeStatus } from '../../shared/runtime-types'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalStringFlag, getRepeatedStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { formatWorkstreamChange } from './format'

type Flags = Map<string, string | boolean>

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

async function requireStageCapabilities(
  context: HandlerContext,
  extraCapability?: string
): Promise<void> {
  const status = await context.client.call<RuntimeStatus>('status.get')
  const capabilities = status.result.capabilities
  if (!capabilities?.includes(WORKSTREAMS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky version does not support workstreams. Update or restart Quirky and try again.'
    )
  }
  if (!capabilities.includes(WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky version does not support workstream pipelines. Update or restart Quirky and try again.'
    )
  }
  if (extraCapability !== undefined && !capabilities.includes(extraCapability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky version does not support task-graph and review stages. Update or restart Quirky and try again.'
    )
  }
}

function parseParams<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.join('.')
    throw invalid(`${path ? `${path}: ` : ''}${issue?.message ?? 'invalid arguments'}`)
  }
  return parsed.data
}

function optionalIdParam(flags: Flags): { id?: string } {
  const id = getOptionalStringFlag(flags, 'id')
  return id === undefined ? {} : { id }
}

function optionalFlag(flags: Flags, name: string, key: string): Record<string, string> {
  const value = getOptionalStringFlag(flags, name)
  return value === undefined ? {} : { [key]: value }
}

function parseOutputBindings(flags: Flags): Record<string, string> | undefined {
  const rawList = getRepeatedStringFlag(flags, 'output')
  if (rawList.length === 0) {
    return undefined
  }
  const outputs: Record<string, string> = {}
  for (const raw of rawList) {
    const separator = raw.indexOf('=')
    const key = separator === -1 ? '' : raw.slice(0, separator).trim()
    const path = separator === -1 ? '' : raw.slice(separator + 1).trim()
    if (!key || !path) {
      throw invalid(`--output must look like <key>=<path> (got "${raw}")`)
    }
    outputs[key] = path
  }
  return outputs
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readFlagFile(context: HandlerContext, name: string): Promise<string> {
  const path = resolve(context.cwd, getRequiredStringFlag(context.flags, name))
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    throw invalid(
      `Could not read --${name} file at ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/** The parsed JSON of `--file`, as a params fragment: a bare array lands under `arrayKey`. */
async function readJsonFileBody(
  context: HandlerContext,
  arrayKey: string | null
): Promise<Record<string, unknown>> {
  const raw = await readFlagFile(context, 'file')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw invalid(
      `--file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (Array.isArray(parsed) && arrayKey !== null) {
    return { [arrayKey]: parsed }
  }
  if (isRecord(parsed)) {
    return parsed
  }
  throw invalid(
    arrayKey === null ? '--file must hold a JSON object' : '--file must hold a JSON object or array'
  )
}

function stageKindHandler(
  verb: string,
  method: string,
  buildParams: (context: HandlerContext) => Promise<unknown>
): CommandHandler {
  return async (context) => {
    const params = await buildParams(context)
    await requireStageCapabilities(context, WORKSTREAM_PIPELINES_STAGE_KINDS_CAPABILITY)
    const response = await context.client.call<WorkstreamMutationResult>(method, params)
    printResult(response, context.json, (result) => formatWorkstreamChange(verb, result.workstream))
  }
}

function formatStageShow(result: WorkstreamStageShowResult): string {
  const { stage, state, pipelineName, previousHandoff } = result.stage
  const lines = [
    `${pipelineName} · ${stage.name} (${stage.id}) — ${state.status}`,
    `Round: ${state.round} · Attempts: ${state.attempts} · Relaunches: ${state.relaunches}`
  ]
  if (previousHandoff) {
    lines.push(`Previous handoff: ${previousHandoff}`)
  }
  if (state.handoffNote) {
    lines.push(`Handoff: ${state.handoffNote}`)
  }
  return lines.join('\n')
}

function formatStageLaunch(result: StageLaunchResult): string {
  if (result.ok) {
    return `Launched ${result.binding.role} session ${result.binding.sessionId} (${result.binding.agent}, ${result.binding.surface}).`
  }
  return `Stage launch blocked (${result.reason}); filed decision ${result.decision.number} (${result.decision.id}).`
}

function formatStageAdvance(result: StageAdvanceResult): string {
  switch (result.outcome) {
    case 'passed':
      return 'Stage passed.'
    case 'needs-decision':
      return `Waiting on decision ${result.decision.number} (${result.decision.id}).`
    case 'missing-outputs':
      return `Missing outputs: ${result.missingOutputs.map((entry) => `${entry.key}=${entry.path}`).join(', ')}`
    case 'gate-failed':
      return `Gate failed: ${result.gateResults.map((entry) => `${entry.memberKey}: ${entry.status}`).join('; ')}`
  }
}

function formatStageSkip(result: WorkstreamStageSkipRequestResult): string {
  return result.decision
    ? `Requested skip; decision ${result.decision.number} (${result.decision.id}).`
    : formatWorkstreamChange('Skipped stage', result.workstream)
}

export const WORKSTREAM_STAGE_HANDLERS: Record<string, CommandHandler> = {
  'workstream stage show': async (context) => {
    const params = parseParams(workstreamStageShowParams, {
      ...optionalIdParam(context.flags),
      ...optionalFlag(context.flags, 'stage', 'stageId')
    })
    await requireStageCapabilities(context)
    const response = await context.client.call<WorkstreamStageShowResult>(
      'workstream.stageShow',
      params
    )
    printResult(response, context.json, formatStageShow)
  },
  'workstream stage launch': async (context) => {
    const params = parseParams(workstreamStageLaunchParams, {
      ...optionalIdParam(context.flags),
      ...optionalFlag(context.flags, 'stage', 'stageId'),
      role: getRequiredStringFlag(context.flags, 'role'),
      ...optionalFlag(context.flags, 'member', 'memberWorkspaceKey'),
      ...optionalFlag(context.flags, 'host', 'memberHostId'),
      brief: getRequiredStringFlag(context.flags, 'brief'),
      ...(context.flags.get('relaunch') === true ? { relaunch: true } : {})
    })
    await requireStageCapabilities(context)
    const response = await context.client.call<StageLaunchResult>('workstream.stageLaunch', params)
    printResult(response, context.json, formatStageLaunch)
  },
  'workstream stage advance': async (context) => {
    const params = parseParams(workstreamStageAdvanceParams, {
      ...optionalIdParam(context.flags),
      ...optionalFlag(context.flags, 'stage', 'stageId')
    })
    await requireStageCapabilities(context)
    const response = await context.client.call<StageAdvanceResult>(
      'workstream.stageAdvance',
      params
    )
    printResult(response, context.json, formatStageAdvance)
  },
  'workstream stage skip': async (context) => {
    const params = parseParams(workstreamStageSkipRequestParams, {
      ...optionalIdParam(context.flags),
      ...optionalFlag(context.flags, 'stage', 'stageId'),
      reason: getRequiredStringFlag(context.flags, 'reason')
    })
    await requireStageCapabilities(context)
    const response = await context.client.call<WorkstreamStageSkipRequestResult>(
      'workstream.stageSkipRequest',
      params
    )
    printResult(response, context.json, formatStageSkip)
  },
  'workstream stage verdict': async (context) => {
    const pass = context.flags.get('pass') === true
    const fail = context.flags.get('fail') === true
    if (pass === fail) {
      throw invalid('Pass exactly one of --pass or --fail')
    }
    const params = parseParams(workstreamStageVerdictParams, {
      ...optionalIdParam(context.flags),
      ...optionalFlag(context.flags, 'stage', 'stageId'),
      verdict: pass ? 'pass' : 'fail',
      summary: getRequiredStringFlag(context.flags, 'summary'),
      findingKeys: getRepeatedStringFlag(context.flags, 'finding-key'),
      ...optionalFlag(context.flags, 'relayed-from', 'relayedFrom')
    })
    await requireStageCapabilities(context)
    const response = await context.client.call<WorkstreamMutationResult>(
      'workstream.stageVerdict',
      params
    )
    printResult(response, context.json, (result) =>
      formatWorkstreamChange('Recorded verdict', result.workstream)
    )
  },
  'workstream stage handoff': async (context) => {
    const outputs = parseOutputBindings(context.flags)
    const params = parseParams(workstreamStageHandoffParams, {
      ...optionalIdParam(context.flags),
      ...optionalFlag(context.flags, 'stage', 'stageId'),
      note: getRequiredStringFlag(context.flags, 'note'),
      ...(outputs ? { outputs } : {}),
      ...optionalFlag(context.flags, 'test-command', 'testCommand'),
      ...optionalFlag(context.flags, 'test-file', 'testFile')
    })
    await requireStageCapabilities(context)
    const response = await context.client.call<WorkstreamMutationResult>(
      'workstream.stageHandoff',
      params
    )
    printResult(response, context.json, (result) =>
      formatWorkstreamChange('Recorded handoff', result.workstream)
    )
  },
  'workstream stage tasks submit': stageKindHandler(
    'Submitted task graph',
    'workstream.stageTasksSubmit',
    async (context) =>
      parseParams(workstreamStageTasksSubmitParams, {
        ...(await readJsonFileBody(context, 'tasks')),
        ...optionalIdParam(context.flags),
        ...optionalFlag(context.flags, 'stage', 'stageId')
      })
  ),
  'workstream stage tasks amend': stageKindHandler(
    'Amended task graph',
    'workstream.stageTasksAmend',
    async (context) =>
      parseParams(workstreamStageTasksAmendParams, {
        ...(await readJsonFileBody(context, null)),
        ...optionalIdParam(context.flags),
        ...optionalFlag(context.flags, 'stage', 'stageId')
      })
  ),
  'workstream stage task': stageKindHandler(
    'Applied task action',
    'workstream.stageTaskAction',
    async (context) => {
      const addScope = getRepeatedStringFlag(context.flags, 'add-scope')
      const contract = context.flags.has('contract-file')
        ? await readFlagFile(context, 'contract-file')
        : undefined
      return parseParams(workstreamStageTaskActionParams, {
        ...optionalIdParam(context.flags),
        ...optionalFlag(context.flags, 'stage', 'stageId'),
        taskId: getRequiredStringFlag(context.flags, 'task'),
        action: getRequiredStringFlag(context.flags, 'action'),
        ...(addScope.length > 0 ? { addScope } : {}),
        ...(contract === undefined ? {} : { contract }),
        ...optionalFlag(context.flags, 'head', 'head'),
        reason: getRequiredStringFlag(context.flags, 'reason')
      })
    }
  ),
  'workstream stage rework': stageKindHandler(
    'Recorded rework',
    'workstream.stageRework',
    async (context) =>
      parseParams(workstreamStageReworkParams, {
        ...optionalIdParam(context.flags),
        ...optionalFlag(context.flags, 'stage', 'stageId'),
        checkpointId: getRequiredStringFlag(context.flags, 'checkpoint'),
        taskId: getRequiredStringFlag(context.flags, 'task'),
        reason: getRequiredStringFlag(context.flags, 'reason')
      })
  ),
  'workstream stage lens-report': stageKindHandler(
    'Recorded lens report',
    'workstream.stageLensReport',
    async (context) =>
      parseParams(workstreamStageLensReportParams, {
        report: await readJsonFileBody(context, null),
        ...optionalIdParam(context.flags),
        ...optionalFlag(context.flags, 'stage', 'stageId')
      })
  ),
  'workstream stage lens-relaunch': stageKindHandler(
    'Relaunched lens',
    'workstream.stageLensRelaunch',
    async (context) =>
      parseParams(workstreamStageLensRelaunchParams, {
        ...optionalIdParam(context.flags),
        ...optionalFlag(context.flags, 'stage', 'stageId'),
        lensId: getRequiredStringFlag(context.flags, 'lens')
      })
  ),
  'workstream stage rulings': stageKindHandler(
    'Recorded rulings',
    'workstream.stageRulings',
    async (context) =>
      parseParams(workstreamStageRulingsParams, {
        ...(await readJsonFileBody(context, 'rulings')),
        ...optionalIdParam(context.flags),
        ...optionalFlag(context.flags, 'stage', 'stageId')
      })
  ),
  'workstream stage fix-packets': stageKindHandler(
    'Submitted fix packets',
    'workstream.stageFixPackets',
    async (context) =>
      parseParams(workstreamStageFixPacketsParams, {
        ...(await readJsonFileBody(context, 'packets')),
        ...optionalIdParam(context.flags),
        ...optionalFlag(context.flags, 'stage', 'stageId')
      })
  )
}
