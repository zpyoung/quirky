import type { WorkflowDefinition } from '../../shared/issues/workflows/workflow-types'
import type { RuntimeRpcSuccess } from '../../shared/runtime-rpc-envelope'
import type { HandlerContext } from '../dispatch'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime-client'
import { enumFlag, listFlag, valueFlag } from './issue-arguments'
import { formatProblem, problemsOfError } from './issue-workflow-format'
import type { DefinitionPatch } from './issue-workflow-drafts'

const APPROVALS: readonly WorkflowDefinition['approval'][] = ['ask', 'auto']
const MAX_ACTIVE_RANGE = { min: 1, max: 20 }

export function print<T>(
  ctx: HandlerContext,
  response: RuntimeRpcSuccess<T>,
  format: (value: T) => string
): void {
  printResult(response, ctx.json, format)
}

/** The workflow slug given as the positional argument. */
export function workflowSlug(ctx: HandlerContext): string {
  const slug = valueFlag(ctx, 'workflow')
  if (slug) {
    return slug
  }
  throw new RuntimeClientError('invalid_argument', 'Missing workflow')
}

export function runIdArgument(ctx: HandlerContext): string {
  const id = valueFlag(ctx, 'run-id')
  if (id) {
    return id
  }
  throw new RuntimeClientError('invalid_argument', 'Missing run id')
}

export function integerFlag(
  ctx: HandlerContext,
  name: string,
  range: { min: number; max: number }
): number | undefined {
  const raw = valueFlag(ctx, name)
  if (raw === undefined) {
    return undefined
  }
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed < range.min || parsed > range.max) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${name} must be a whole number from ${range.min} to ${range.max}`
    )
  }
  return parsed
}

export function positiveIntegerFlag(ctx: HandlerContext, name: string): number | undefined {
  return integerFlag(ctx, name, { min: 1, max: Number.MAX_SAFE_INTEGER })
}

function booleanTextFlag(ctx: HandlerContext, name: string): boolean | undefined {
  const raw = valueFlag(ctx, name)
  if (raw === undefined) {
    return undefined
  }
  if (raw === 'true' || raw === 'false') {
    return raw === 'true'
  }
  throw new RuntimeClientError('invalid_argument', `--${name} must be true or false`)
}

/** The fields `edit` changes, each present only when its flag was given. */
export function definitionPatch(ctx: HandlerContext): DefinitionPatch {
  const name = valueFlag(ctx, 'name')
  const maxActive = integerFlag(ctx, 'max-active', MAX_ACTIVE_RANGE)
  const approval = enumFlag(ctx, 'approval', APPROVALS)
  const alsoRuns = booleanTextFlag(ctx, 'also-runs')
  return {
    ...(name === undefined ? {} : { name }),
    ...(maxActive === undefined ? {} : { maxActive }),
    ...(approval === undefined ? {} : { approval }),
    ...(alsoRuns === undefined ? {} : { claimsIssue: !alsoRuns })
  }
}

/** `--assume step=output` pairs as the map the dry run takes. */
export function assumptions(ctx: HandlerContext): Record<string, string> | undefined {
  const pairs = listFlag(ctx, 'assume')
  if (pairs === undefined) {
    return undefined
  }
  const assumed: Record<string, string> = {}
  for (const pair of pairs) {
    const separator = pair.indexOf('=')
    if (separator <= 0 || separator === pair.length - 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--assume expects <step>=<output>, got ${pair}`
      )
    }
    assumed[pair.slice(0, separator)] = pair.slice(separator + 1)
  }
  return assumed
}

/** Runs a call that sends workflow text, and lists each problem the host found as `<line>:<column> <message>`. */
export async function reportingProblems<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'invalid_argument') {
      for (const problem of problemsOfError(error.data)) {
        console.error(formatProblem(problem))
      }
    }
    throw error
  }
}
