import type { z } from 'zod'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../shared/fork-workstreams/capability'
import {
  workstreamAttachFileParams,
  workstreamEscalateParams,
  workstreamGetParams,
  workstreamListParams,
  workstreamLogParams,
  workstreamMilestoneParams,
  workstreamTodoAddParams,
  workstreamTodoReorderParams,
  workstreamTodoUpdateParams
} from '../../shared/fork-workstreams/workstream-rpc-contract'
import type {
  WorkstreamAttachFileResult,
  WorkstreamEscalateParams,
  WorkstreamEscalateResult,
  WorkstreamGetResult,
  WorkstreamListResult,
  WorkstreamMutationResult,
  WorkstreamTodoUpdateParams
} from '../../shared/fork-workstreams/workstream-types'
import type { RuntimeStatus } from '../../shared/runtime-types'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalStringFlag, getRepeatedStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import {
  formatAttachedFile,
  formatEscalation,
  formatWorkstreamChange,
  formatWorkstreamDetail,
  formatWorkstreamList
} from './format'

type Flags = Map<string, string | boolean>

const MIN_ESCALATION_OPTIONS = 2

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

async function requireWorkstreamsCapability(context: HandlerContext): Promise<void> {
  const status = await context.client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(WORKSTREAMS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky version does not support workstreams. Update or restart Quirky and try again.'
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
    await requireWorkstreamsCapability(context)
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
  }
}
