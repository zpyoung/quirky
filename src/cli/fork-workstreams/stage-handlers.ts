import type { z } from 'zod'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/capability'
import { WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/pipeline-capability'
import type {
  StageAdvanceResult,
  StageLaunchResult,
  WorkstreamStageShowResult,
  WorkstreamStageSkipRequestResult
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import {
  workstreamStageAdvanceParams,
  workstreamStageHandoffParams,
  workstreamStageLaunchParams,
  workstreamStageShowParams,
  workstreamStageSkipRequestParams,
  workstreamStageVerdictParams
} from '../../shared/fork-workstreams/workstream-rpc-contract'
import {
  workstreamStageInspectParams,
  type WorkstreamStageInspectResult
} from '../../shared/fork-workstreams/workstream-stage-inspection-contract'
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

async function requireStageCapabilities(context: HandlerContext): Promise<void> {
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
  'workstream stage inspect': async (context) => {
    const id = getRequiredStringFlag(context.flags, 'id')
    const member = getOptionalStringFlag(context.flags, 'member')
    const directory = getOptionalStringFlag(context.flags, 'directory')
    const file = getOptionalStringFlag(context.flags, 'file')
    if (
      (file !== undefined && directory !== undefined) ||
      (!member && (file !== undefined || directory !== undefined))
    ) {
      throw invalid('Use --file or --directory with --member, not both.')
    }
    const params = parseParams(
      workstreamStageInspectParams,
      member === undefined
        ? { id, operation: 'members' }
        : file === undefined
          ? { id, member, operation: 'directory', path: directory ?? '' }
          : { id, member, operation: 'file', path: file }
    )
    const response = await context.client
      .call<WorkstreamStageInspectResult>('workstream.stageInspect', params)
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'This workstream host does not support stage member inspection.'
          )
        }
        throw error
      })
    printResult(response, context.json, (result) => {
      switch (result.kind) {
        case 'members':
          return result.members.length === 0
            ? 'No members on this workstream’s owner host.'
            : result.members
                .map(({ workspaceKey, branch }) =>
                  branch ? `${workspaceKey} (${branch})` : workspaceKey
                )
                .join('\n')
        case 'directory':
          return [
            ...result.entries.map(({ name, kind }) => (kind === 'directory' ? `${name}/` : name)),
            ...(result.truncated ? ['Directory listing truncated.'] : [])
          ].join('\n')
        case 'file':
          return result.content
      }
    })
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
  }
}
