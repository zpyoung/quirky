import type { z } from 'zod'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/capability'
import { WORKSTREAM_LIAISON_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/liaison-capability'
import { WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/liaison-summary-capability'
import { WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/pipeline-capability'
import type {
  StageAdvanceResult,
  StageLaunchResult,
  WorkstreamStageShowResult,
  WorkstreamStageSkipRequestResult
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import {
  workstreamAttachFileParams,
  workstreamDecisionListParams,
  workstreamDecisionPassParams,
  workstreamDecisionRequestParams,
  workstreamDecisionSettleParams,
  workstreamDirectiveParams,
  workstreamReportParams,
  workstreamRuleAddParams,
  workstreamRuleRemoveParams,
  workstreamSummarySetParams,
  workstreamEscalateParams,
  workstreamGetParams,
  workstreamListParams,
  workstreamLogParams,
  workstreamMilestoneParams,
  workstreamTodoAddParams,
  workstreamTodoReorderParams,
  workstreamTodoUpdateParams
  ,
  workstreamStageAdvanceParams,
  workstreamStageHandoffParams,
  workstreamStageLaunchParams,
  workstreamStageShowParams,
  workstreamStageSkipRequestParams,
  workstreamStageVerdictParams
} from '../../shared/fork-workstreams/workstream-rpc-contract'
import type {
  WorkstreamAttachFileResult,
  WorkstreamDecisionListResult,
  WorkstreamDecisionResult,
  WorkstreamRuleAddResult,
  WorkstreamEscalateParams,
  WorkstreamEscalateResult,
  WorkstreamGetResult,
  WorkstreamListResult,
  WorkstreamMutationResult,
  WorkstreamSummarySetResult,
  WorkstreamTodoUpdateParams
} from '../../shared/fork-workstreams/workstream-types'
import type { RuntimeStatus } from '../../shared/runtime-types'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalStringFlag, getRepeatedStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import {
  formatAttachedFile,
  formatDecision,
  formatDecisionList,
  formatEscalation,
  formatRule,
  formatSummarySet,
  formatWorkstreamChange,
  formatWorkstreamDetail,
  formatWorkstreamList
} from './format'

type Flags = Map<string, string | boolean>

const MIN_ESCALATION_OPTIONS = 2

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

async function requireWorkstreamsCapability(
  context: HandlerContext,
  options: { liaison?: boolean; liaisonSummary?: boolean; pipelines?: boolean } = {}
): Promise<void> {
  const status = await context.client.call<RuntimeStatus>('status.get')
  const capabilities = status.result.capabilities
  if (!capabilities?.includes(WORKSTREAMS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky version does not support workstreams. Update or restart Quirky and try again.'
    )
  }
  if (options.liaison && !capabilities.includes(WORKSTREAM_LIAISON_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky version does not support the workstream liaison. Update or restart Quirky and try again.'
    )
  }
  if (
    options.liaisonSummary &&
    !capabilities.includes(WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky version does not support the workstream liaison summary. Update or restart Quirky and try again.'
    )
  }
  if (options.pipelines && !capabilities.includes(WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky version does not support workstream pipelines. Update or restart Quirky and try again.'
    )
  }
}

/** Validates against the shared RPC schema so a malformed call fails before it reaches the app. */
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

function parseEscalationOption(raw: string): { id: string; label: string } {
  const separator = raw.indexOf('=')
  const id = separator === -1 ? '' : raw.slice(0, separator).trim()
  const label = separator === -1 ? '' : raw.slice(separator + 1).trim()
  if (id.length === 0 || label.length === 0) {
    throw invalid(`--option must look like <id>=<label> (got "${raw}")`)
  }
  return { id, label }
}

function optionalRepeated(flags: Flags, name: string): string[] | undefined {
  const values = getRepeatedStringFlag(flags, name)
  return values.length === 0 ? undefined : values
}

function optionalRefs(flags: Flags, names: { todoIds?: string; workerSessionIds?: string }) {
  const todoIds = names.todoIds === undefined ? undefined : optionalRepeated(flags, names.todoIds)
  const workerSessionIds =
    names.workerSessionIds === undefined
      ? undefined
      : optionalRepeated(flags, names.workerSessionIds)
  if (todoIds === undefined && workerSessionIds === undefined) {
    return {}
  }
  return {
    refs: {
      ...(todoIds === undefined ? {} : { todoIds }),
      ...(workerSessionIds === undefined ? {} : { workerSessionIds })
    }
  }
}

function optionalFlag(flags: Flags, name: string, key: string): Record<string, string> {
  const value = getOptionalStringFlag(flags, name)
  return value === undefined ? {} : { [key]: value }
}

function parseDecisionOptions(flags: Flags): { id: string; label: string }[] {
  const options = getRepeatedStringFlag(flags, 'option').map(parseEscalationOption)
  if (new Set(options.map((option) => option.id)).size !== options.length) {
    throw invalid('Each --option needs a distinct id')
  }
  return options
}

function buildDecisionRequestParams(flags: Flags) {
  return parseParams(workstreamDecisionRequestParams, {
    ...optionalIdParam(flags),
    question: getRequiredStringFlag(flags, 'question'),
    options: parseDecisionOptions(flags),
    ...optionalRefs(flags, { todoIds: 'todo', workerSessionIds: 'worker' }),
    ...optionalFlag(flags, 'floor', 'floor'),
    ...optionalFlag(flags, 'request', 'requestId')
  })
}

function buildDecisionSettleParams(flags: Flags) {
  const optionId = getOptionalStringFlag(flags, 'option')
  const text = getOptionalStringFlag(flags, 'text')
  if ((optionId === undefined) === (text === undefined)) {
    throw invalid('Pass exactly one of --option <id> or --text <text>')
  }
  return parseParams(workstreamDecisionSettleParams, {
    ...optionalIdParam(flags),
    decisionId: getRequiredStringFlag(flags, 'decision-id'),
    ...(optionId === undefined ? {} : { optionId }),
    ...(text === undefined ? {} : { text }),
    precedentId: getRequiredStringFlag(flags, 'precedent')
  })
}

function buildDecisionPassParams(flags: Flags) {
  const options = parseDecisionOptions(flags)
  return parseParams(workstreamDecisionPassParams, {
    ...optionalIdParam(flags),
    decisionId: getRequiredStringFlag(flags, 'decision-id'),
    ...optionalFlag(flags, 'question', 'question'),
    ...(options.length === 0 ? {} : { options })
  })
}

function buildEscalateParams(flags: Flags): WorkstreamEscalateParams {
  const options = getRepeatedStringFlag(flags, 'option').map(parseEscalationOption)
  if (options.length < MIN_ESCALATION_OPTIONS) {
    throw invalid(`Pass at least ${MIN_ESCALATION_OPTIONS} --option <id>=<label> flags`)
  }
  if (new Set(options.map((option) => option.id)).size !== options.length) {
    throw invalid('Each --option needs a distinct id')
  }
  const workstreamId = getOptionalStringFlag(flags, 'id')
  const requestId = getOptionalStringFlag(flags, 'request')
  return parseParams(workstreamEscalateParams, {
    ...optionalFlag(flags, 'floor', 'floor'),
    ...(workstreamId === undefined ? {} : { workstreamId }),
    workerSessionId: getRequiredStringFlag(flags, 'worker'),
    ...(requestId === undefined ? {} : { requestId }),
    question: getRequiredStringFlag(flags, 'question'),
    options
  })
}

function buildTodoUpdateParams(
  flags: Flags,
  forced?: { state: 'done' }
): WorkstreamTodoUpdateParams {
  const text = getOptionalStringFlag(flags, 'text')
  const state = forced?.state ?? getOptionalStringFlag(flags, 'state')
  const owner = getOptionalStringFlag(flags, 'owner')
  if (text === undefined && state === undefined && owner === undefined) {
    throw invalid('Nothing to update; pass --text, --state, or --owner')
  }
  return parseParams(workstreamTodoUpdateParams, {
    ...optionalIdParam(flags),
    todoId: getRequiredStringFlag(flags, 'todo-id'),
    ...(text === undefined ? {} : { text }),
    ...(state === undefined ? {} : { state }),
    ...(owner === undefined ? {} : { ownerSessionId: owner })
  })
}

async function callTodoMutation(
  context: HandlerContext,
  method: 'workstream.todoAdd' | 'workstream.todoUpdate' | 'workstream.todoReorder',
  params: unknown,
  verb: string
): Promise<void> {
  await requireWorkstreamsCapability(context)
  const response = await context.client.call<WorkstreamMutationResult>(method, params)
  printResult(response, context.json, (result) => formatWorkstreamChange(verb, result.workstream))
}

async function callVoidMethod(
  context: HandlerContext,
  method: 'workstream.log' | 'workstream.milestone',
  params: unknown,
  confirmation: string
): Promise<void> {
  await requireWorkstreamsCapability(context)
  const response = await context.client.call<void>(method, params)
  printResult(response, context.json, () => confirmation)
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

export const WORKSTREAM_HANDLERS: Record<string, CommandHandler> = {
  'workstream show': async (context) => {
    // get declares id required, but an orchestrator session omits it and the app resolves it
    const params = parseParams(workstreamGetParams.partial(), optionalIdParam(context.flags))
    await requireWorkstreamsCapability(context)
    const response = await context.client.call<WorkstreamGetResult>('workstream.get', params)
    printResult(response, context.json, formatWorkstreamDetail)
  },
  'workstream todo add': async (context) => {
    const params = parseParams(workstreamTodoAddParams, {
      ...optionalIdParam(context.flags),
      text: getRequiredStringFlag(context.flags, 'text')
    })
    await callTodoMutation(context, 'workstream.todoAdd', params, 'Added todo')
  },
  'workstream todo update': async (context) => {
    const params = buildTodoUpdateParams(context.flags)
    await callTodoMutation(context, 'workstream.todoUpdate', params, 'Updated todo')
  },
  'workstream todo done': async (context) => {
    const params = buildTodoUpdateParams(context.flags, { state: 'done' })
    await callTodoMutation(context, 'workstream.todoUpdate', params, 'Marked todo done')
  },
  'workstream todo reorder': async (context) => {
    const todoIds = getRepeatedStringFlag(context.flags, 'todo-id')
    if (todoIds.length === 0) {
      throw invalid('Pass the todo ids in their new order')
    }
    const params = parseParams(workstreamTodoReorderParams, {
      ...optionalIdParam(context.flags),
      todoIds
    })
    await callTodoMutation(context, 'workstream.todoReorder', params, 'Reordered todos')
  },
  'workstream log': async (context) => {
    const params = parseParams(workstreamLogParams, {
      ...optionalIdParam(context.flags),
      text: getRequiredStringFlag(context.flags, 'text')
    })
    await callVoidMethod(context, 'workstream.log', params, 'Logged.')
  },
  'workstream escalate': async (context) => {
    const params = buildEscalateParams(context.flags)
    await requireWorkstreamsCapability(context, { liaison: params.floor !== undefined })
    const response = await context.client.call<WorkstreamEscalateResult>(
      'workstream.escalate',
      params
    )
    printResult(response, context.json, formatEscalation)
  },
  'workstream milestone': async (context) => {
    const params = parseParams(workstreamMilestoneParams, {
      ...optionalIdParam(context.flags),
      text: getRequiredStringFlag(context.flags, 'text')
    })
    await callVoidMethod(context, 'workstream.milestone', params, 'Milestone recorded.')
  },
  'workstream attach-file': async (context) => {
    const params = parseParams(workstreamAttachFileParams, {
      ...optionalIdParam(context.flags),
      workerSessionId: getRequiredStringFlag(context.flags, 'worker'),
      path: getRequiredStringFlag(context.flags, 'path')
    })
    await requireWorkstreamsCapability(context)
    const response = await context.client.call<WorkstreamAttachFileResult>(
      'workstream.attachFile',
      params
    )
    printResult(response, context.json, formatAttachedFile)
  },
  'workstream decision request': async (context) => {
    const params = buildDecisionRequestParams(context.flags)
    await requireWorkstreamsCapability(context, { liaison: true })
    const response = await context.client.call<WorkstreamDecisionResult>(
      'workstream.decisionRequest',
      params
    )
    printResult(response, context.json, (result) => formatDecision('Requested', result.decision))
  },
  'workstream decision settle': async (context) => {
    const params = buildDecisionSettleParams(context.flags)
    await requireWorkstreamsCapability(context, { liaison: true })
    const response = await context.client.call<WorkstreamDecisionResult>(
      'workstream.decisionSettle',
      params
    )
    printResult(response, context.json, (result) => formatDecision('Settled', result.decision))
  },
  'workstream decision pass': async (context) => {
    const params = buildDecisionPassParams(context.flags)
    await requireWorkstreamsCapability(context, { liaison: true })
    const response = await context.client.call<WorkstreamDecisionResult>(
      'workstream.decisionPass',
      params
    )
    printResult(response, context.json, (result) => formatDecision('Passed', result.decision))
  },
  'workstream decision list': async (context) => {
    const params = parseParams(workstreamDecisionListParams, {
      ...optionalIdParam(context.flags),
      ...optionalFlag(context.flags, 'state', 'state')
    })
    await requireWorkstreamsCapability(context, { liaison: true })
    const response = await context.client.call<WorkstreamDecisionListResult>(
      'workstream.decisionList',
      params
    )
    printResult(response, context.json, formatDecisionList)
  },
  'workstream report': async (context) => {
    const params = parseParams(workstreamReportParams, {
      ...optionalIdParam(context.flags),
      text: getRequiredStringFlag(context.flags, 'text'),
      ...(context.flags.get('milestone') === true ? { milestone: true } : {}),
      ...optionalRefs(context.flags, { todoIds: 'todo' })
    })
    await requireWorkstreamsCapability(context, { liaison: true })
    const response = await context.client.call<void>('workstream.report', params)
    printResult(response, context.json, () => 'Reported.')
  },
  'workstream directive': async (context) => {
    const params = parseParams(workstreamDirectiveParams, {
      ...optionalIdParam(context.flags),
      text: getRequiredStringFlag(context.flags, 'text'),
      ...optionalRefs(context.flags, { todoIds: 'todo' })
    })
    await requireWorkstreamsCapability(context, { liaison: true })
    const response = await context.client.call<void>('workstream.directive', params)
    printResult(response, context.json, () => 'Directive sent.')
  },
  'workstream summary set': async (context) => {
    const params = parseParams(workstreamSummarySetParams, {
      ...optionalIdParam(context.flags),
      whereThingsStand: getRequiredStringFlag(context.flags, 'stand'),
      next: getRequiredStringFlag(context.flags, 'next'),
      ...optionalFlag(context.flags, 'risks', 'risks'),
      reason: getRequiredStringFlag(context.flags, 'reason')
    })
    await requireWorkstreamsCapability(context, { liaison: true, liaisonSummary: true })
    const response = await context.client.call<WorkstreamSummarySetResult>(
      'workstream.summarySet',
      params
    )
    printResult(response, context.json, formatSummarySet)
  },
  'workstream rule add': async (context) => {
    const params = parseParams(workstreamRuleAddParams, {
      ...optionalIdParam(context.flags),
      text: getRequiredStringFlag(context.flags, 'text'),
      ...optionalFlag(context.flags, 'from', 'fromDecisionId')
    })
    await requireWorkstreamsCapability(context, { liaison: true })
    const response = await context.client.call<WorkstreamRuleAddResult>(
      'workstream.ruleAdd',
      params
    )
    printResult(response, context.json, (result) => formatRule('Added rule', result.rule))
  },
  'workstream rule rm': async (context) => {
    const params = parseParams(workstreamRuleRemoveParams, {
      ...optionalIdParam(context.flags),
      ruleId: getRequiredStringFlag(context.flags, 'rule-id')
    })
    await requireWorkstreamsCapability(context, { liaison: true })
    const response = await context.client.call<void>('workstream.ruleRemove', params)
    printResult(response, context.json, () => 'Rule removed.')
  },
  'workstream list': async (context) => {
    const archived = context.flags.get('archived')
    const query = getOptionalStringFlag(context.flags, 'query')
    const params = parseParams(workstreamListParams, {
      ...(archived === undefined ? {} : { archived: archived === true || archived === 'true' }),
      ...(query === undefined ? {} : { query })
    })
    await requireWorkstreamsCapability(context)
    const response = await context.client.call<WorkstreamListResult>('workstream.list', params)
    printResult(response, context.json, formatWorkstreamList)
  },
  'workstream stage show': async (context) => {
    const params = parseParams(workstreamStageShowParams, {
      ...optionalIdParam(context.flags),
      ...optionalFlag(context.flags, 'stage', 'stageId')
    })
    await requireWorkstreamsCapability(context, { pipelines: true })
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
    await requireWorkstreamsCapability(context, { pipelines: true })
    const response = await context.client.call<StageLaunchResult>('workstream.stageLaunch', params)
    printResult(response, context.json, formatStageLaunch)
  },
  'workstream stage advance': async (context) => {
    const params = parseParams(workstreamStageAdvanceParams, {
      ...optionalIdParam(context.flags),
      ...optionalFlag(context.flags, 'stage', 'stageId')
    })
    await requireWorkstreamsCapability(context, { pipelines: true })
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
    await requireWorkstreamsCapability(context, { pipelines: true })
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
    await requireWorkstreamsCapability(context, { pipelines: true })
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
    await requireWorkstreamsCapability(context, { pipelines: true })
    const response = await context.client.call<WorkstreamMutationResult>(
      'workstream.stageHandoff',
      params
    )
    printResult(response, context.json, (result) =>
      formatWorkstreamChange('Recorded handoff', result.workstream)
    )
  }
}
