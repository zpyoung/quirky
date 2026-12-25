import { HEIMDALL_CHANNELS } from '../../shared/fork-heimdall/api'
import { HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY } from '../../shared/fork-heimdall/capability'
import type { WatcherTarget } from '../../shared/fork-heimdall/fleet-types'
import type { ObjectiveRequirementsResult } from '../../shared/fork-heimdall-objective/requirement-api'
import {
  RequirementRequestSchema,
  type RequirementRequestResult
} from '../../shared/fork-heimdall-objective/requirement-contract'
import type { RuntimeStatus } from '../../shared/runtime-types'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { readTextFlag } from './create-flag-values'
import { parseHeimdallCreateSchema } from './create-input-validation'
import { formatObjectiveRequirements, formatRequirementProposal } from './requirement-text-format'
import { resolveWatcherRow } from './watcher-row'

async function objectiveTarget({ client, flags }: HandlerContext): Promise<WatcherTarget> {
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'The running Quirky runtime does not support requirement tracking. Update or restart Quirky and try again.'
    )
  }
  const watcherId = getRequiredStringFlag(flags, 'watcher-id')
  const row = await resolveWatcherRow(client, watcherId)
  if (row.entry.enrollment.kind !== 'objective') {
    throw new RuntimeClientError(
      'invalid_argument',
      `Heimdall watcher ${watcherId} is not an objective watcher`
    )
  }
  return row.target
}

function revisionFlag(flags: HandlerContext['flags']): number | undefined {
  const value = getOptionalStringFlag(flags, 'revision')
  if (value === undefined) {
    return undefined
  }
  if (!/^[1-9]\d{0,8}$/u.test(value)) {
    throw new RuntimeClientError('invalid_argument', '--revision must be a positive whole number.')
  }
  return Number(value)
}

function parseRequestFile(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--file must hold a JSON requirement request: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

export const HEIMDALL_REQUIREMENT_HANDLERS: Record<string, CommandHandler> = {
  'heimdall requirements': async (context) => {
    const revision = revisionFlag(context.flags)
    const sourceId = getOptionalStringFlag(context.flags, 'source')
    const response = await context.client.call<ObjectiveRequirementsResult>(
      HEIMDALL_CHANNELS.objectiveRequirements,
      {
        target: await objectiveTarget(context),
        filter: {
          ...(revision === undefined ? {} : { revision }),
          ...(sourceId === undefined ? {} : { source: { sourceId } })
        },
        include: ['intent', 'source']
      }
    )
    printResult(response, context.json, formatObjectiveRequirements)
  },
  'heimdall propose-requirements': async (context) => {
    const text = readTextFlag(context.flags, 'file', context.cwd)
    if (text === undefined) {
      throw new RuntimeClientError('invalid_argument', 'Pass the proposal with --file <path>.')
    }
    const request = parseHeimdallCreateSchema(
      RequirementRequestSchema,
      parseRequestFile(text),
      '--file'
    )
    const response = await context.client.call<RequirementRequestResult>(
      HEIMDALL_CHANNELS.proposeObjectiveRequirements,
      { target: await objectiveTarget(context), request }
    )
    printResult(response, context.json, formatRequirementProposal)
    if (response.result.status === 'refused') {
      process.exitCode = 1
    }
  }
}
